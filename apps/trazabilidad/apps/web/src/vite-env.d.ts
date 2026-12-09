/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

// Sello del build, inyectado por Vite (`define`) desde vite.config.ts.
declare const __SELLO_VERSION__: {
  readonly version: string;
  readonly commit: string;
  readonly construido: string;
};
