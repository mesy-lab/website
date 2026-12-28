export const portalUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
export const portalKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
export const portalConfigured = Boolean(portalUrl && portalKey);
