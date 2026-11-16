import { Global, Inject, Injectable, Module } from "@nestjs/common";
import { Redactor, type SecretHandle } from "@nexus/redaction";

export const REDACTOR = Symbol("NEXUS_REDACTOR");

/**
 * Registers decrypted secrets with the redactor for as long as they are in memory and exposes `redact()` /
 * `redactJson()` for persistence and serialization (research R12).
 */
@Injectable()
export class RedactionService {
  constructor(@Inject(REDACTOR) private readonly redactor: Redactor) {}

  /** Registers a decrypted secret; call the returned function to unregister when it is dropped. */
  registerSecret(secret: string): () => void {
    const handle: SecretHandle = this.redactor.register(secret);
    return () => {
      this.redactor.unregister(handle);
    };
  }

  redact(text: string): string {
    return this.redactor.redact(text);
  }

  redactJson<T>(value: T): T {
    return this.redactor.redactDeep(value) as T;
  }
}

@Global()
@Module({
  providers: [{ provide: REDACTOR, useFactory: () => new Redactor() }, RedactionService],
  exports: [REDACTOR, RedactionService],
})
export class RedactionModule {}
