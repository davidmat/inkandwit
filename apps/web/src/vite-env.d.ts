/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_URL?: string;
  readonly VITE_COMMIT?: string;
  readonly VITE_ADMIN_URL?: string;
  readonly VITE_WEBMCP_TRIAL_TOKEN?: string;
  readonly VITE_SERVICE_WORKER?: string;
}
