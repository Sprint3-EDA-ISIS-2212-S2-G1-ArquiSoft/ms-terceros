import { Module } from '@nestjs/common';
import { ProveedoresModule } from '../proveedores/proveedores.module';
import { VaultPciService } from '../seguridad/vault-pci.service';
import { DesembolsosController } from './desembolsos.controller';
import { DesembolsosRepository } from './desembolsos.repository';
import { SiniestrosAprobadosConsumer } from './siniestros-aprobados.consumer';

@Module({
  imports: [ProveedoresModule],
  controllers: [DesembolsosController],
  providers: [
    VaultPciService,
    DesembolsosRepository,
    SiniestrosAprobadosConsumer,
  ],
  exports: [DesembolsosRepository],
})
export class DesembolsosModule {}
