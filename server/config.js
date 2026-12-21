// Central configuration. Secrets only ever come from environment variables.

export const REPO = process.env.RR_REPO || 'omg-boy/resiliroute';
export const DATA_BRANCH = 'data';
export const RAW_BASE = `https://raw.githubusercontent.com/${REPO}/${DATA_BRANCH}`;

// Public URL of the deployed app (used by the hourly collector to archive driver reports).
export const PUBLIC_URL = process.env.RR_PUBLIC_URL || 'https://resiliroute-ner.vercel.app';

export const TOMTOM_KEY = () => process.env.TOMTOM_API_KEY || '';

export const SACHET_STATES = ['assam', 'meghalaya', 'manipur', 'mizoram', 'nagaland', 'tripura', 'arunachal', 'sikkim'];
