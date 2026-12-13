/**
 * AQZS Education — Media Upload Routes
 *
 * POST /api/v1/media/sign
 *   Publisher requests a signed upload token → uploads directly from browser to Cloudinary.
 *   The API secret never touches the browser.
 *
 * POST /api/v1/media/confirm
 *   After Cloudinary confirms the upload, the publisher portal calls this to save
 *   the asset record to MongoDB and optionally link it to a question/test/announcement.
 *
 * DELETE /api/v1/media/:publicId
 *   Publisher deletes an asset from Cloudinary and archives the MongoDB record.
 *
 * GET /api/v1/media
 *   List all media assets uploaded by this publisher (paginated).
 */

import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission, recordAdminAudit } from '../middleware/auth.mjs';
import { getSignedUploadParams, confirmUpload, deleteAsset } from '../cloudinary.mjs';
import { connectMongo, MediaAsset } from '../db-mongo.mjs';

const router = Router();

// ── Sign a browser-direct upload ──────────────────────────────────────────
router.post('/sign', requireAuth, requirePermission('question:write'), async (req, res) => {
  const schema = z.object({
    folder: z.enum(['aqzs_rexu/questions', 'aqzs_rexu/banners', 'aqzs_rexu/announcements', 'aqzs_rexu/misc']).default('aqzs_rexu/misc'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid folder' });

  try {
    const params = getSignedUploadParams(parsed.data.folder, req.auth.sub);
    return res.json({ ok: true, uploadParams: params });
  } catch (err) {
    return res.status(503).json({ error: err.message });
  }
});

// ── Confirm upload — save to MongoDB ──────────────────────────────────────
router.post('/confirm', requireAuth, requirePermission('question:write'), async (req, res) => {
  const schema = z.object({
    publicId:  z.string().min(1),
    secureUrl: z.string().url(),
    format:    z.string().optional(),
    width:     z.number().int().optional(),
    height:    z.number().int().optional(),
    bytes:     z.number().int().optional(),
    folder:    z.string().optional(),
    linkedTo:  z.object({
      kind: z.enum(['question', 'mock_test', 'announcement', 'banner', 'other']),
      id:   z.string().nullable().optional(),
    }).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid confirm payload', details: parsed.error.flatten() });

  try {
    const asset = await confirmUpload({ ...parsed.data, uploadedBy: req.auth.sub });
    await recordAdminAudit(req, {
      action: 'MEDIA_UPLOADED',
      resourceType: 'MediaAsset',
      resourceId: asset.publicId,
      summary: `Uploaded ${asset.format || 'image'} to ${asset.folder} (${Math.round((asset.bytes || 0) / 1024)} KB).`,
    });
    return res.status(201).json({ ok: true, asset });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ── Delete asset ──────────────────────────────────────────────────────────
router.delete('/:publicId(*)', requireAuth, requirePermission('question:write'), async (req, res) => {
  try {
    const result = await deleteAsset(req.params.publicId, req.auth.sub);
    await recordAdminAudit(req, {
      action: 'MEDIA_DELETED',
      resourceType: 'MediaAsset',
      resourceId: req.params.publicId,
      summary: `Deleted media asset ${req.params.publicId} from Cloudinary (result: ${result.result}).`,
    });
    return res.json({ ok: true, cloudinaryResult: result });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ── List assets for this publisher ────────────────────────────────────────
router.get('/', requireAuth, requirePermission('question:write'), async (req, res) => {
  await connectMongo();
  const folder  = req.query.folder ? String(req.query.folder) : undefined;
  const kind    = req.query.kind   ? String(req.query.kind)   : undefined;
  const limit   = Math.min(parseInt(req.query.limit  || '50', 10), 200);
  const skip    = Math.max(parseInt(req.query.skip   || '0',  10), 0);

  const filter = { isArchived: false };
  if (folder) filter.folder = folder;
  if (kind)   filter['linkedTo.kind'] = kind;

  const [assets, total] = await Promise.all([
    MediaAsset.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    MediaAsset.countDocuments(filter),
  ]);

  return res.json({ assets, total, limit, skip });
});

export default router;
