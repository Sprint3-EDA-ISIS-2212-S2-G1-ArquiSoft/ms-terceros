import { Injectable, Logger } from '@nestjs/common';
import { Proveedor, Simulador } from './simulador';

/**
 * Adaptador hacia la pasarela de pagos (PCI-DSS).
 *
 * Nunca loguea PII (documento/nombre) ni PAN en texto plano: solo registra
 * identificadores opacos y los ultimos 4 digitos enmascarados.
 */
@Injectable()
export class PagosAdapter {
  private readonly logger = new Logger(PagosAdapter.name);

  constructor(private readonly simulador: Simulador) {}

  async procesarCobro(_documento: string, monto: string): Promise<boolean> {
    this.logger.log(`Procesando cobro de ${monto} (PII omitido por PCI-DSS)`);
    return this.simulador.llamar(Proveedor.PAGOS, 'procesarCobro', true);
  }

  /**
   * Desembolso de indemnizacion de siniestro usando los datos detokenizados
   * exclusivamente en memoria y devolviendo referencia de pasarela PCI.
   */
  async procesarDesembolsoPci(entrada: {
    siniestroId: string;
    monto: string;
    pan: string;
    ultimos4: string;
    correlationId: string;
  }): Promise<{ exitoso: boolean; referenciaPasarela: string }> {
    // Validacion minima en memoria antes de enviar a pasarela PCI (sin loguear PAN)
    if (!entrada.pan || entrada.pan.length < 13) {
      throw new Error('PAN detokenizado invalido para pasarela PCI');
    }
    const ok = await this.simulador.llamar(
      Proveedor.PAGOS,
      'procesarDesembolso',
      true,
    );
    const referenciaPasarela = `PAY-${entrada.siniestroId.slice(0, 8).toUpperCase()}`;
    this.logger.log(
      JSON.stringify({
        evento: 'desembolso_pasarela_pci',
        siniestroId: entrada.siniestroId,
        monto: entrada.monto,
        ultimos4: `****${entrada.ultimos4}`,
        referenciaPasarela,
        correlationId: entrada.correlationId,
        exitoso: ok,
      }),
    );
    return { exitoso: ok, referenciaPasarela };
  }
}
