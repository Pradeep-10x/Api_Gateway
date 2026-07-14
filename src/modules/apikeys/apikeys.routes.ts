import { Router } from "express";
import { prisma } from "../../config/prisma";
import { requireAuth } from "../../middleware/requireAuth";
import { createKey, revoke, serialize } from "./apikey.service";

// Mounted at /api — endpoints under /api/keys/ (mirrors the DRF router).
export const apikeysRouter = Router();

apikeysRouter.use(requireAuth);

// GET /api/keys/ — list the caller's keys.
apikeysRouter.get("/keys/", async (req, res) => {
  const keys = await prisma.apiKey.findMany({
    where: { ownerId: req.authUser!.id },
    orderBy: { createdAt: "desc" },
  });
  res.json(keys.map(serialize));
});

// POST /api/keys/ — create a key; the raw secret is returned exactly once.
apikeysRouter.post("/keys/", async (req, res) => {
  const { name, scopes, expires_at } = req.body ?? {};
  if (!name) {
    res.status(400).json({ name: ["This field is required."] });
    return;
  }
  const { instance, raw } = await createKey({
    ownerId: req.authUser!.id,
    name,
    scopes: Array.isArray(scopes) ? scopes : [],
    expiresAt: expires_at ? new Date(expires_at) : null,
  });
  res.status(201).json({ ...serialize(instance), key: raw });
});

// DELETE /api/keys/:id/ — hard delete a key you own.
apikeysRouter.delete("/keys/:id/", async (req, res) => {
  const key = await ownedKey(req.params.id, req.authUser!.id);
  if (!key) {
    res.status(404).json({ detail: "Not found." });
    return;
  }
  await prisma.apiKey.delete({ where: { id: key.id } });
  res.status(204).end();
});

// POST /api/keys/:id/revoke/ — deactivate a key.
apikeysRouter.post("/keys/:id/revoke/", async (req, res) => {
  const key = await ownedKey(req.params.id, req.authUser!.id);
  if (!key) {
    res.status(404).json({ detail: "Not found." });
    return;
  }
  await revoke(key.id);
  const fresh = await prisma.apiKey.findUnique({ where: { id: key.id } });
  res.json(serialize(fresh!));
});

// POST /api/keys/:id/rotate/ — revoke and reissue with the same settings.
apikeysRouter.post("/keys/:id/rotate/", async (req, res) => {
  const old = await ownedKey(req.params.id, req.authUser!.id);
  if (!old) {
    res.status(404).json({ detail: "Not found." });
    return;
  }
  await revoke(old.id);
  const { instance, raw } = await createKey({
    ownerId: req.authUser!.id,
    name: old.name,
    scopes: old.scopes as unknown[],
    expiresAt: old.expiresAt,
  });
  res.status(201).json({ ...serialize(instance), key: raw });
});

async function ownedKey(idParam: string, ownerId: number) {
  const id = parseInt(idParam, 10);
  if (Number.isNaN(id)) return null;
  const key = await prisma.apiKey.findUnique({ where: { id } });
  return key && key.ownerId === ownerId ? key : null;
}
