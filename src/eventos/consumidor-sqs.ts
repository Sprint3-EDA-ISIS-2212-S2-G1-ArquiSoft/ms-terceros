import {
  DeleteMessageCommand,
  Message,
  ReceiveMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { Logger } from '@nestjs/common';

export interface OpcionesConsumidor {
  nombre: string;
  colaUrl: string;
  cliente: SQSClient;
  concurrencia: number;
  maxMensajes: number;
  procesar: (mensaje: Message) => Promise<void>;
  logger: Logger;
}

/**
 * Consumidor generico SQS con long polling (20 s), contrapresion acotada y
 * garantia at-least-once (DeleteMessage solo si procesar() termina OK).
 */
export class ConsumidorSqs {
  private activo = false;
  private ciclos: Promise<void>[] = [];

  constructor(private readonly opciones: OpcionesConsumidor) {}

  iniciar(): void {
    const { nombre, colaUrl, concurrencia, maxMensajes, logger } =
      this.opciones;
    this.activo = true;
    for (let i = 0; i < concurrencia; i++) {
      this.ciclos.push(this.ciclo());
    }
    logger.log(
      `Consumidor ${nombre} escuchando ${colaUrl} (concurrencia ${concurrencia} x ${maxMensajes} mensajes)`,
    );
  }

  async detener(): Promise<void> {
    this.activo = false;
    await Promise.allSettled(this.ciclos);
  }

  private async ciclo(): Promise<void> {
    const { colaUrl, cliente, maxMensajes, logger, nombre } = this.opciones;
    while (this.activo) {
      let mensajes: Message[] = [];
      try {
        const respuesta = await cliente.send(
          new ReceiveMessageCommand({
            QueueUrl: colaUrl,
            MaxNumberOfMessages: maxMensajes,
            WaitTimeSeconds: this.activo ? 20 : 0,
            MessageSystemAttributeNames: ['ApproximateReceiveCount'],
          }),
        );
        mensajes = respuesta.Messages ?? [];
      } catch (error) {
        logger.error(`${nombre}: ReceiveMessage fallo: ${String(error)}`);
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }

      await Promise.all(
        mensajes.map(async (mensaje) => {
          try {
            await this.opciones.procesar(mensaje);
            await cliente.send(
              new DeleteMessageCommand({
                QueueUrl: colaUrl,
                ReceiptHandle: mensaje.ReceiptHandle,
              }),
            );
          } catch (error) {
            const intentos = mensaje.Attributes?.ApproximateReceiveCount ?? '?';
            logger.warn(
              `${nombre}: mensaje ${mensaje.MessageId} fallo (intento ${intentos}), se reintentara: ${String(error)}`,
            );
          }
        }),
      );
    }
  }
}
