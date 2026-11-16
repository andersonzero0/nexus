import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC = "nexus:is-public";
/** Exempts a route from the session guard (only /health, /auth/state, /auth/setup, /auth/login). */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC, true);
