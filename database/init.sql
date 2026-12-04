-- BD Terceros (ADR-010 · ASR Seguridad PCI-DSS):
-- Persiste desembolsos idempotentes por event_id y siniestro_id.
-- 0 bytes de PII (nombre/documento) ni PAN en claro: solo tokens opacos y mascara PCI.

CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA public;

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
