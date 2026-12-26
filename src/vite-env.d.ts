/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string
  readonly VITE_BASE_PATH?: string
  /** Full URL of a chat server ending in /chat (scripts/chat-local). Unset = the `chat` Edge Function. */
  readonly VITE_CHAT_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
