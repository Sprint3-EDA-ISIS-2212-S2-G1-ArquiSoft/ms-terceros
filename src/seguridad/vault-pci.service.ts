import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface DatosDetokenizadosPci {
  nombre: string;
  documento: string;
  pan: string;
  ultimos4: string;
  vaultLatencyMs: number;
}

interface BloqueDescifrado {
  siniestroId: string;
  tokenPii: string;
  tokenPago: string;
  montoIndemnizacion: string;
  titularHash: string;
}

/**
 * Cliente PCI-DSS de HashiCorp Vault para ms-terceros (Tácticas 2 y 3).
 *
 * Opera con politica de minimo privilegio (`terceros-pci-policy`):
 *  - SOLO lectura en `secret/data/pii/*` y `secret/data/pagos/*`
 *  - SOLO descifrado en `transit/decrypt/solventa-pagos`
 *  - Los datos detokenizados viven UNICAMENTE en memoria durante el desembolso
 *    y nunca se loguean ni se persisten en claro.
 */
@Injectable()
export class VaultPciService {
  private readonly logger = new Logger(VaultPciService.name);
  private readonly vaultAddr: string;
  private readonly vaultToken: string;
  private readonly transitKey: string;
  private readonly latenciasMs: number[] = [];

  constructor(private readonly config: ConfigService) {
    this.vaultAddr = (
      this.config.get<string>('VAULT_ADDR', 'http://localhost:8200') || ''
    ).replace(/\/$/, '');
    this.vaultToken = this.config.get<string>('VAULT_TOKEN', '');
    this.transitKey = this.config.get<string>(
      'VAULT_TRANSIT_KEY',
      'solventa-pagos',
    );
  }

  async descifrarYDetokenizar(entrada: {
    siniestroId: string;
    tokenPii: string;
    tokenPago: string;
    payloadCifrado: string;
  }): Promise<DatosDetokenizadosPci> {
    if (!this.vaultToken) {
      throw new Error('VAULT_TOKEN no configurado en ms-terceros');
    }

    const t0 = performance.now();

    // 1) Descifrar payload AES-256-GCM y leer tokens en paralelo
    const [decryptResp, piiResp, pagoResp] = await Promise.all([
      this.llamarVault<{ data: { plaintext: string } }>(
        'POST',
        `/v1/transit/decrypt/${this.transitKey}`,
        { ciphertext: entrada.payloadCifrado },
      ),
      this.llamarVault<{
        data: { data: { nombre: string; documento: string } };
      }>('GET', `/v1/secret/data/pii/${entrada.tokenPii}`),
      this.llamarVault<{ data: { data: { pan: string; ultimos4: string } } }>(
        'GET',
        `/v1/secret/data/pagos/${entrada.tokenPago}`,
      ),
    ]);

    // 2) Verificar integridad entre el bloque cifrado y los metadatos del evento
    const bloque = JSON.parse(
      Buffer.from(decryptResp.data.plaintext, 'base64').toString('utf8'),
    ) as BloqueDescifrado;

    if (
      bloque.siniestroId !== entrada.siniestroId ||
      bloque.tokenPii !== entrada.tokenPii ||
      bloque.tokenPago !== entrada.tokenPago
    ) {
      throw new Error(
        `Integridad de payload cifrado invalida para siniestro ${entrada.siniestroId}`,
      );
    }

    const vaultLatencyMs =
      Math.round((performance.now() - t0) * 100) / 100;
    this.registrarLatencia(vaultLatencyMs);

    return {
      nombre: piiResp.data.data.nombre,
      documento: piiResp.data.data.documento,
      pan: pagoResp.data.data.pan,
      ultimos4: pagoResp.data.data.ultimos4,
      vaultLatencyMs,
    };
  }

  private async llamarVault<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const res = await fetch(`${this.vaultAddr}${path}`, {
        method,
        headers: {
          'X-Vault-Token': this.vaultToken,
          'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        this.logger.error(`Vault ${method} ${path} -> HTTP ${res.status}: ${txt}`);
        throw new Error(`Vault rechazo operacion (${res.status})`);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  private registrarLatencia(ms: number): void {
    this.latenciasMs.push(ms);
    if (this.latenciasMs.length > 5000) {
      this.latenciasMs.shift();
    }
  }

  obtenerMetricasLatencia() {
    if (this.latenciasMs.length === 0) {
      return { muestras: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0 };
    }
    const ordenadas = [...this.latenciasMs].sort((a, b) => a - b);
    const pct = (p: number) => {
      const idx = Math.min(
        ordenadas.length - 1,
        Math.ceil((p / 100) * ordenadas.length) - 1,
      );
      return ordenadas[Math.max(0, idx)];
    };
    return {
      muestras: ordenadas.length,
      p50Ms: pct(50),
      p95Ms: pct(95),
      p99Ms: pct(99),
      maxMs: ordenadas[ordenadas.length - 1],
    };
  }
}
