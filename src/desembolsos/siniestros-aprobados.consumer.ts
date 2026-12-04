import { Message, SQSClient } from '@aws-sdk/client-sqs';
import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { configAws } from '../eventos/aws-config';
import { ConsumidorSqs } from '../eventos/consumidor-sqs';
import { leerSobre } from '../eventos/sobre';
import { PagosAdapter } from '../proveedores/pagos.adapter';
import { VaultPciService } from '../seguridad/vault-pci.service';
import { DesembolsosRepository } from './desembolsos.repository';

export const TIPO_SINIESTRO_APROBADO = 'siniestros.SiniestroAprobado';

export interface SiniestroAprobadoData {
  siniestroId: string;
  polizaId: string;
  numeroPoliza: string;
  montoIndemnizacion: string;
  descripcionEvento: string;
  tokenPii: string;
  tokenPago: string;
  metodoPagoEnmascarado: string;
  payloadCifrado: string;
  aprobadoEn: string;
}

/**
 * Consumidor PCI-DSS de siniestros.SiniestroAprobado (SQS: terceros--siniestros-SiniestroAprobado).
 *
 * Solo arranca si SQS_COLA_SINIESTROS_URL esta definida (retrocompatible con
 * otros experimentos que levantan ms-terceros solo para Open Data / KYC).
 */
@Injectable()
export class SiniestrosAprobadosConsumer
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(SiniestrosAprobadosConsumer.name);
  private consumidor?: ConsumidorSqs;
  private procesados = 0;
  private duplicadosIgnorados = 0;
  private errores = 0;

  constructor(
    private readonly config: ConfigService,
    private readonly vault: VaultPciService,
    private readonly pagos: PagosAdapter,
    private readonly repo: DesembolsosRepository,
  ) {}

  onApplicationBootstrap(): void {
    const colaUrl = this.config.get<string>('SQS_COLA_SINIESTROS_URL');
    if (!colaUrl) {
      this.logger.log(
        'SQS_COLA_SINIESTROS_URL vacia: consumidor de desembolsos inactivo',
      );
      return;
    }
    this.consumidor = new ConsumidorSqs({
      nombre: 'terceros-desembolsos-pci',
      colaUrl,
      cliente: new SQSClient(configAws(this.config)),
      concurrencia: Number(this.config.get<string>('SQS_CONCURRENCIA', '2')),
      maxMensajes: Number(this.config.get<string>('SQS_MAX_MENSAJES', '5')),
      procesar: (mensaje) => this.procesar(mensaje),
      logger: this.logger,
    });
    this.consumidor.iniciar();
  }

  private async procesar(mensaje: Message): Promise<void> {
    try {
      const sobre = leerSobre<SiniestroAprobadoData>(mensaje.Body);
      if (sobre.type !== TIPO_SINIESTRO_APROBADO) {
        this.logger.warn(`Tipo inesperado ${sobre.type}; se descarta`);
        return;
      }

      const d = sobre.data;

      // 1) Idempotencia antes de llamar a Vault o a la pasarela (evita doble desembolso)
      const yaProcesado = await this.repo.existeEventoOSiniestro(
        sobre.eventId,
        d.siniestroId,
      );
      if (yaProcesado) {
        this.duplicadosIgnorados++;
        return;
      }

      // 2) Descifrar AES-256-GCM y detokenizar en HashiCorp Vault (terceros-pci-policy)
      const pci = await this.vault.descifrarYDetokenizar({
        siniestroId: d.siniestroId,
        tokenPii: d.tokenPii,
        tokenPago: d.tokenPago,
        payloadCifrado: d.payloadCifrado,
      });

      // 3) Desembolsar en pasarela PCI usando datos sensibles SOLO en memoria
      const pago = await this.pagos.procesarDesembolsoPci({
        siniestroId: d.siniestroId,
        monto: d.montoIndemnizacion,
        pan: pci.pan,
        ultimos4: pci.ultimos4,
        correlationId: sobre.correlationId,
      });
      if (!pago.exitoso) {
        throw new Error(`Pasarela rechazo desembolso ${d.siniestroId}`);
      }

      // 4) Persistir registro tokenizado (0 PII/PAN en BD Terceros)
      const insertado = await this.repo.guardarIdempotente({
        eventId: sobre.eventId,
        siniestroId: d.siniestroId,
        polizaId: d.polizaId,
        numeroPoliza: d.numeroPoliza,
        monto: d.montoIndemnizacion,
        tokenPii: d.tokenPii,
        tokenPago: d.tokenPago,
        metodoPagoEnmascarado: d.metodoPagoEnmascarado,
        referenciaPasarela: pago.referenciaPasarela,
        estado: 'DESEMBOLSADO',
        correlationId: sobre.correlationId,
        vaultLatencyMs: pci.vaultLatencyMs,
        procesadoEn: new Date().toISOString(),
      });

      if (insertado) {
        this.procesados++;
      } else {
        this.duplicadosIgnorados++;
      }
    } catch (err) {
      this.errores++;
      throw err;
    }
  }

  obtenerContadores() {
    return {
      procesados: this.procesados,
      duplicadosIgnorados: this.duplicadosIgnorados,
      errores: this.errores,
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.consumidor?.detener();
  }
}
