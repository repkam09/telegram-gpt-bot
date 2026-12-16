import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { Logger } from "./logger";
import { Config } from "./config";


export class SupabaseInstance {
    private static client: SupabaseClient | null = null;

    public static async init(): Promise<void> {
        if (!Config.SUPABASE_URL) {
            throw new Error("SUPABASE_URL is not set in Config");
        }

        if (!Config.SUPABASE_PUBLISHABLE_KEY) {
            throw new Error("SUPABASE_PUBLISHABLE_KEY is not set in Config");
        }

        SupabaseInstance.client = createClient(Config.SUPABASE_URL, Config.SUPABASE_PUBLISHABLE_KEY);

        // Check that the client functions
        try {
            const { error } = await SupabaseInstance.client.auth.getSession();
            if (error) {
                Logger.error("Supabase", `Error initializing Supabase client: ${error.message}`);
                throw new Error(`Error initializing Supabase client: ${error.message}`);
            }

            Logger.info("Supabase", "Supabase client initialized and connection verified");
        } catch (error) {
            Logger.error("Supabase", `Error verifying Supabase client connection: ${(error as Error).message}`);
            throw new Error(`Error verifying Supabase client connection: ${(error as Error).message}`, { cause: error });
        }

        Logger.info("Supabase", "SupabaseInstance initialized successfully");

    }

    public static async signInWithPassword(email: string, password: string): Promise<{ accessToken: string | null; error: Error | null }> {
        if (!SupabaseInstance.client) {
            Logger.error("Supabase", "Supabase client is not initialized");
            return { accessToken: null, error: new Error("Supabase client is not initialized") };
        }

        try {
            const { data, error } = await SupabaseInstance.client.auth.signInWithPassword({ email, password });

            if (error || !data || !data.session) {
                Logger.warn("Supabase", `Supabase sign-in failed: ${error?.message || "No session data returned"}`);
                return { accessToken: null, error: error || new Error("No session data returned") };
            }

            return { accessToken: data.session.access_token, error: null };
        } catch (error) {
            Logger.error("Supabase", `Error signing in with Supabase: ${(error as Error).message}`);
            return { accessToken: null, error: error as Error };
        }
    }
}
