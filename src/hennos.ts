import { Logger } from "./singletons/logger";
import { HennosTemporalWorker } from "./worker";
import { Database } from "./database";
import { TelegramInstance } from "./client/telegram";
import { WebhookInstance } from "./client/api";
import { Config } from "./singletons/config";
import { SupabaseInstance } from "./singletons/supabase";
import { createEmailScheduleWorkflow, deleteEmailScheduleWorkflow } from "./temporal/email/schedule";
import { TelegramLegacyInstance } from "./client/legacy/legacy";
import { checkBrowserInstalled } from "./tools/FetchWebpageContent";
import { createMemoryBatchSchedule, deleteMemoryBatchSchedule } from "./temporal/memory/schedule";
import { createSupabaseKeepaliveSchedule, deleteSupabaseKeepaliveSchedule } from "./temporal/supabase/schedule";

async function start() {
    Logger.info("Hennos", "Starting Hennos...");
    await Database.init();
    await checkBrowserInstalled();

    Logger.info("Hennos", "Initializing clients...");


    if (Config.HENNOS_TELEGRAM_ENABLED) {
        Logger.info("Hennos", "Initializing Telegram client...");
        await TelegramInstance.init();
        await TelegramLegacyInstance.init();
    } else {
        Logger.info("Hennos", "Telegram client is disabled. Skipping...");
    }

    if (Config.HENNOS_SUPABASE_ENABLED) {
        Logger.info("Hennos", "Initializing Supabase client...");
        await SupabaseInstance.init();
    } else {
        Logger.info("Hennos", "Supabase client is disabled. Skipping...");
    }

    if (Config.HENNOS_SUPABASE_ENABLED
        && Config.SUPABASE_KEEPALIVE_EMAIL
        && Config.SUPABASE_KEEPALIVE_PASSWORD) {
        Logger.info("Hennos", "Initializing Supabase Keepalive Schedule...");
        await createSupabaseKeepaliveSchedule();
    } else {
        Logger.info("Hennos", "Supabase Keepalive Schedule is disabled. Skipping...");
        await deleteSupabaseKeepaliveSchedule();
    }

    if (Config.HENNOS_API_ENABLED) {
        Logger.info("Hennos", "Initializing API client...");
        await WebhookInstance.init();
    } else {
        Logger.info("Hennos", "API client is disabled. Skipping...");
    }

    if (Config.HENNOS_GMAIL_ENABLED) {
        Logger.info("Hennos", "Initializing Email Schedule Workflow...");
        await createEmailScheduleWorkflow();
    } else {
        Logger.info("Hennos", "Email Schedule Workflow is disabled. Skipping...");
        await deleteEmailScheduleWorkflow();
    }

    if (Config.HENNOS_MEMORY_EXTRACTION_ENABLED) {
        Logger.info("Hennos", "Initializing Memory Batch Schedule...");
        await createMemoryBatchSchedule();
    } else {
        Logger.info("Hennos", "Memory extraction is disabled. Skipping...");
        await deleteMemoryBatchSchedule();
    }

    Logger.info("Hennos", "Starting Temporal worker...");
    return HennosTemporalWorker.init();
}

// A stray rejection should be logged, not take down the Telegram client and the Temporal worker with it.
process.on("unhandledRejection", (reason: unknown) => {
    const error = reason instanceof Error ? reason : new Error(String(reason));
    Logger.error("Hennos", `Unhandled promise rejection: ${error.message}`, error);
});

start().catch((err: unknown) => {
    const error = err instanceof Error ? err : new Error(String(err));
    Logger.error("Hennos", `Hennos failed to start or the Temporal worker stopped: ${error.message}`, error);
    process.exit(1);
});
