export interface Env {
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  MICROSOFT_CLIENT_ID: string;
  UMAMI_URL?: string;
  UMAMI_WEBSITE_ID?: string;
  UMAMI_USER_SALT?: string;
  UMAMI_DEBUG?: string;
  MIN_PLUGIN_VERSION?: string;
  REQUIRE_PLUGIN_VERSION_HEADER?: string;
  UPGRADE_MESSAGE?: string;
  SERVER_NOTICE?: string;
}
