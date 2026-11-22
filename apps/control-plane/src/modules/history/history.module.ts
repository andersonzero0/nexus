import { Module } from "@nestjs/common";
import { HistoryController } from "./history.controller.js";
import { HistoryService } from "./history.service.js";

/** `GET /history` (spec 003): the union of tasks and tool-using conversations. Read-only over existing tables. */
@Module({ controllers: [HistoryController], providers: [HistoryService] })
export class HistoryModule {}
