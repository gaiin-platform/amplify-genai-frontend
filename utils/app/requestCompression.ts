export const NO_COMPRESSION_PATHS = ['/billing', '/se', '/amp', '/vu-agent', '/user-data', '/data-disclosure', '/integrations', '/notebook', '/artifacts/docs'];

export const shouldCompressPath = (path: string): boolean => !NO_COMPRESSION_PATHS.includes(path);
