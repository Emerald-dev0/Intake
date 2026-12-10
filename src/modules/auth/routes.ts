import { Router, type Request, type Response } from 'express';
import { assertPublic } from '../providers/routes.ts';
import { publicSignInConfig } from './google.ts';

export interface SignInRouterDeps {
  env: NodeJS.ProcessEnv;
}

/** Booleans only: no client ids, secrets or callback URLs. */
export function createSignInRouter(deps: SignInRouterDeps): Router {
  const router = Router();
  router.get('/config', (_req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    const body = publicSignInConfig(deps.env);
    try {
      assertPublic(body);
    } catch {
      return res.status(500).json({ error: 'Something went wrong.' });
    }
    return res.json(body);
  });
  return router;
}
