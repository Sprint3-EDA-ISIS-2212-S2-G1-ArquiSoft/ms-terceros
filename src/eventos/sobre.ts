export interface Sobre<T> {
  eventId: string;
  type: string;
  version: number;
  occurredAt: string;
  producer: string;
  correlationId: string;
  actor: string;
  data: T;
}

export function leerSobre<T>(cuerpo: string | undefined): Sobre<T> {
  if (!cuerpo) throw new Error('Mensaje SQS sin cuerpo');
  const sobre = JSON.parse(cuerpo) as Sobre<T>;
  if (!sobre.eventId || !sobre.type || sobre.data === undefined) {
    throw new Error('El mensaje no tiene el sobre comun (eventId/type/data)');
  }
  return sobre;
}
