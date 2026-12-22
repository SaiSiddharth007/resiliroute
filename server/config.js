// Central configuration. Secrets only ever come from environment variables.

// The repository moved accounts; the old address stays as a fallback for the history log.
export const REPOS = [process.env.RR_REPO, 'SaiSiddharth007/resiliroute', 'omg-boy/resiliroute'].filter(Boolean);
export const DATA_BRANCH = 'data';
export const rawUrls = (file) => REPOS.map((r) => `https://raw.githubusercontent.com/${r}/${DATA_BRANCH}/${file}`);

// Public URL of the deployed app (used by the hourly collector to archive driver reports).
export const PUBLIC_URL = process.env.RR_PUBLIC_URL || 'https://resiliroute-ner.vercel.app';

export const TOMTOM_KEY = () => process.env.TOMTOM_API_KEY || '';

export const SACHET_STATES = ['assam', 'meghalaya', 'manipur', 'mizoram', 'nagaland', 'tripura', 'arunachal', 'sikkim'];
