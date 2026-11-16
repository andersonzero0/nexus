import { Controller, Get } from "@nestjs/common";
import { buildOpenApi } from "@nexus/contracts";

/** `GET /api/openapi.json` — generated from the Zod contracts, so docs and validation cannot drift. */
@Controller("openapi.json")
export class OpenApiController {
  private doc: Record<string, unknown> | undefined;

  @Get()
  get(): Record<string, unknown> {
    return (this.doc ??= buildOpenApi());
  }
}
