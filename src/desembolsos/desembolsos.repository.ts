import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';

export interface RegistroDesembolso {
  id: string;
  eventId: string;
  siniestroId: string;
  polizaId: string;
  numeroPoliza: string;
  monto: string;
  tokenPii: string;
  tokenPago: string;
  metodoPagoEnmascarado: string;
  referenciaPasarela: string;
  estado: 'DESEMBOLSADO';
  correlationId: string;
  vaultLatencyMs: number;
  procesadoEn: string;
}

/**
 * Persistencia idempotente de desembolsos en BD Terceros (PostgreSQL con TLS).
 *
 * Retrocompatibilidad: si DB_HOST no esta definido (ej. experimento de
 * originaciones de Ivonne), opera en memoria sin fallar al arrancar.
 */
@Injectable()
export class DesembolsosRepository implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DesembolsosRepository.name);
  private pool?: Pool;
  private readonly memoria = new Map<string, RegistroDesembolso>();
  private readonly memoriaPorSiniestro = new Set<string>();

  constructor(private readonly config: ConfigService) {}

  async onModuleInit(): Promise<void> {
    const host = this.config.get<string>('DB_HOST');
    if (!host) {
      this.logger.log(
        'DB_HOST no configurado: DesembolsosRepository operara en memoria',
      );
      return;
    }

    const useSsl =
      this.config.get<string>('DB_SSL') === 'true' ||
      host.includes('.rds.amazonaws.com');

    this.pool = new Pool({
      host,
      port: Number(this.config.get<string>('DB_PORT', '5432')),
      user: this.config.get<string>('DB_USER', 'terceros'),
      password: this.config.get<string>('DB_PASSWORD', 'terceros'),
      database: this.config.get<string>('DB_NAME', 'terceros'),
      max: Number(this.config.get<string>('DB_POOL_MAX', '10')),
      ssl: useSsl ? { rejectUnauthorized: false } : undefined,
    });

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS public.desembolsos (
        id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
        event_id uuid NOT NULL UNIQUE,
        siniestro_id uuid NOT NULL UNIQUE,
        poliza_id uuid NOT NULL,
        numero_poliza character varying(64) NOT NULL,
        monto numeric(12,2) NOT NULL,
        token_pii character varying(80) NOT NULL,
        token_pago character varying(80) NOT NULL,
        metodo_pago_enmascarado character varying(32) NOT NULL,
        referencia_pasarela character varying(64) NOT NULL,
        estado character varying(32) NOT NULL,
        correlation_id character varying(64) NOT NULL,
        vault_latency_ms numeric(10,2) DEFAULT 0 NOT NULL,
        procesado_en timestamp with time zone DEFAULT now() NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_desembolsos_correlation
        ON public.desembolsos (correlation_id);
    `);

    this.logger.log(
      `BD Terceros conectada en ${host} (SSL=${useSsl ? 'true' : 'false'})`,
    );
  }

  async existeEventoOSiniestro(
    eventId: string,
    siniestroId: string,
  ): Promise<boolean> {
    if (!this.pool) {
      return (
        this.memoria.has(eventId) || this.memoriaPorSiniestro.has(siniestroId)
      );
    }
    const res = await this.pool.query(
      `SELECT 1 FROM public.desembolsos WHERE event_id = $1 OR siniestro_id = $2 LIMIT 1`,
      [eventId, siniestroId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Inserta el desembolso de forma idempotente (Mutex por UNIQUE event_id/siniestro_id).
   * Retorna false si ya existia (duplicado at-least-once).
   */
  async guardarIdempotente(reg: Omit<RegistroDesembolso, 'id'>): Promise<boolean> {
    if (!this.pool) {
      if (
        this.memoria.has(reg.eventId) ||
        this.memoriaPorSiniestro.has(reg.siniestroId)
      ) {
        return false;
      }
      this.memoria.set(reg.eventId, { id: reg.eventId, ...reg });
      this.memoriaPorSiniestro.add(reg.siniestroId);
      return true;
    }

    const res = await this.pool.query(
      `INSERT INTO public.desembolsos (
         event_id, siniestro_id, poliza_id, numero_poliza, monto,
         token_pii, token_pago, metodo_pago_enmascarado, referencia_pasarela,
         estado, correlation_id, vault_latency_ms, procesado_en
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT DO NOTHING`,
      [
        reg.eventId,
        reg.siniestroId,
        reg.polizaId,
        reg.numeroPoliza,
        reg.monto,
        reg.tokenPii,
        reg.tokenPago,
        reg.metodoPagoEnmascarado,
        reg.referenciaPasarela,
        reg.estado,
        reg.correlationId,
        reg.vaultLatencyMs,
        reg.procesadoEn,
      ],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async listar(limite = 100): Promise<RegistroDesembolso[]> {
    if (!this.pool) {
      return Array.from(this.memoria.values()).slice(0, limite);
    }
    const res = await this.pool.query<{
      id: string;
      event_id: string;
      siniestro_id: string;
      poliza_id: string;
      numero_poliza: string;
      monto: string;
      token_pii: string;
      token_pago: string;
      metodo_pago_enmascarado: string;
      referencia_pasarela: string;
      estado: 'DESEMBOLSADO';
      correlation_id: string;
      vault_latency_ms: string;
      procesado_en: Date;
    }>(
      `SELECT * FROM public.desembolsos ORDER BY procesado_en DESC LIMIT $1`,
      [limite],
    );
    return res.rows.map((r) => ({
      id: r.id,
      eventId: r.event_id,
      siniestroId: r.siniestro_id,
      polizaId: r.poliza_id,
      numeroPoliza: r.numero_poliza,
      monto: r.monto,
      tokenPii: r.token_pii,
      tokenPago: r.token_pago,
      metodoPagoEnmascarado: r.metodo_pago_enmascarado,
      referenciaPasarela: r.referencia_pasarela,
      estado: r.estado,
      correlationId: r.correlation_id,
      vaultLatencyMs: Number(r.vault_latency_ms),
      procesadoEn: r.procesado_en.toISOString(),
    }));
  }

  async contarTotal(): Promise<number> {
    if (!this.pool) return this.memoria.size;
    const res = await this.pool.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM public.desembolsos`,
    );
    return Number(res.rows[0]?.total ?? 0);
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool?.end().catch(() => undefined);
  }
}
