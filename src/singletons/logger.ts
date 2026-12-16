 

import pino from "pino";
import { Config } from "./config";
import { randomUUID } from "node:crypto";
import { redactSecrets } from "../common/redact";

export class Logger {

    private static instance: string = randomUUID();

    public static get logger() {
        // Fallback to console logging
        return pino({
            level: Config.HENNOS_VERBOSE_LOGGING ? "debug" : "info",
            transport: {
                target: "pino-pretty",
                options: {
                    colorize: true,
                    translateTime: "SYS:standard",
                    singleLine: false,
                    ignore: "pid,hostname,instance,consumer",
                    errorLikeObjectKeys: ["err", "error", "cause", "reason"],
                    sync: true
                },
            },
        });
    }

    static info(workflowId: string | undefined, message?: string): void {
        message = redactSecrets(message);
        if (workflowId) {
            Logger.logger.info({
                consumer: workflowId,
                instance: Logger.instance,
            }, `<${workflowId}> ${message}`);
        } else {
            Logger.logger.info({
                consumer: null,
                instance: Logger.instance,
            }, message);
        }
    }

    static warn(workflowId: string | undefined, message?: string): void {
        message = redactSecrets(message);
        if (workflowId) {
            Logger.logger.warn({
                consumer: workflowId,
                instance: Logger.instance,
            }, `<${workflowId}> ${message}`);
        } else {
            Logger.logger.warn({
                consumer: null,
                instance: Logger.instance,
            }, message);
        }
    }

    static error(workflowId: string | undefined, message?: string, error?: Error): void {
        message = redactSecrets(message);
        if (workflowId) {
            Logger.logger.error({
                consumer: workflowId,
                instance: Logger.instance,
                message: error ? redactSecrets(error.message) : undefined,
                stack: error ? redactSecrets(error.stack) : undefined,
            }, `<${workflowId}> ${message}`);
        } else {
            Logger.logger.error({
                consumer: null,
                instance: Logger.instance,
                message: error ? redactSecrets(error.message) : undefined,
                stack: error ? redactSecrets(error.stack) : undefined,
            }, message);
        }
    }

    static debug(workflowId: string | undefined, message?: string): void {
        message = redactSecrets(message);
        if (Config.HENNOS_VERBOSE_LOGGING) {
            if (workflowId) {
                Logger.logger.debug({
                    consumer: workflowId,
                    instance: Logger.instance,
                }, `<${workflowId}> ${message}`);
            } else {
                Logger.logger.debug({
                    consumer: null,
                    instance: Logger.instance,
                }, message);
            }
        }
    }

    static trace(workflowId: string | undefined, context: string) {
        context = redactSecrets(context);
        Logger.logger.trace({
            consumer: workflowId,
            context: context,
            instance: Logger.instance,
        }, `<${workflowId}> ${context}`);
    }
}
