/** Where the AI design mode's sample pictures live in the image bucket: one folder per account and scope. */
export const LIVE_SCOPE = "live";
/** Pages drawn in new colors, until all of them are there and take the place of the old ones. */
export const RECOLOR_SCOPE = "recolor";
export const sampleFolder = (accountId: string, scope: string): string => `ai-pages/sample/${accountId}/${scope}/`;
