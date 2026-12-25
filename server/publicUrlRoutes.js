import express from 'express';
import { checkPublicUrl, publicUrlFrom, writePublicUrl } from './publicUrl.js';

/**
 * The routes behind Settings → App → Log in another device's address: GET `/` gives { url } (null when none is set),
 * POST `/` { url } sets it (an empty one clears it) and answers { url } as it was saved (normalised, see checkPublicUrl).
 * `publicUrl`: see publicUrlFrom. (Under the login token and the request guard like every other route.)
 */
export function publicUrlRouter(home, publicUrl = publicUrlFrom(home)) {
  const router = express.Router();
  router.get('/', (_req, res) => res.json({ url: publicUrl.current() }));
  router.post('/', (req, res) => {
    if (typeof req.body?.url !== 'string') return res.status(400).json({ error: 'Which address? Send { url } (empty for none).' });
    const checked = checkPublicUrl(req.body.url);
    if (checked.error) return res.status(400).json({ error: checked.error });
    try {
      writePublicUrl(home, checked.url);
    } catch (err) {
      console.error(`branch-space: could not keep the public address: ${err.message}`);
      return res.status(500).json({ error: `Couldn't keep the public address in ${publicUrl.file}: ${err.message}` });
    }
    return res.json({ url: publicUrl.current() });
  });
  return router;
}
