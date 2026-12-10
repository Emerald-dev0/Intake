import { fileURLToPath } from 'node:url';
import type { RequestHandler } from 'express';

const socialImage = fileURLToPath(new URL('../../../public/og.png', import.meta.url));

// Kept for links already shared; any ?path= gets the same static card.
export const getOGPNG: RequestHandler = (_req, res, next) => {
  res.type('png');
  res.sendFile(socialImage, error => { if (error) next(error); });
};
