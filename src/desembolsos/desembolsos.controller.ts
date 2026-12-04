import { Controller, Get, Query } from '@nestjs/common';
import { VaultPciService } from '../seguridad/vault-pci.service';
import { DesembolsosRepository } from './desembolsos.repository';
import { SiniestrosAprobadosConsumer } from './siniestros-aprobados.consumer';

@Controller('desembolsos')
export class DesembolsosController {
  constructor(
    private readonly repo: DesembolsosRepository,
    private readonly consumer: SiniestrosAprobadosConsumer,
    private readonly vault: VaultPciService,
  ) {}

  @Get()
  listar(@Query('limite') limite?: string) {
    const max = Math.min(500, Math.max(1, Number(limite) || 100));
    return this.repo.listar(max);
  }

  @Get('metricas')
  async metricas() {
    return {
      totalPersistidos: await this.repo.contarTotal(),
      consumidor: this.consumer.obtenerContadores(),
      vaultDecrypt: this.vault.obtenerMetricasLatencia(),
    };
  }
}
