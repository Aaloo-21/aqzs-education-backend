/**
 * AQZS Education — Cloudinary Integration
 *
 * Provides:
 *   getSignedUploadParams(folder, uploadedBy)
 *     → Returns params the publisher portal sends directly to Cloudinary
 *       (browser-to-cloud upload — API secret never leaves the server).
 *
 *   confirmUpload(publicId, uploadedBy, linkedTo)
 *     → Called after Cloudinary webhook / client confirms success.
 *       Saves the asset record to MongoDB and returns the secure URL.
 *
 *   deleteAsset(publicId, uploadedBy)
 *     → Deletes from Cloudinary and marks the MongoDB record archived.
 *
 * Folders used:
 *   aqzs_rexu/questions    — question stem & option images
 *   aqzs_rexu/banners      — mock test banner images
 *   aqzs_rexu/announcements — What's New carousel images
 *   aqzs_rexu/misc         — anything else
 *
 * Uses the same Cloudinary account as chulbull / robotics projects but
 * a separate top-level folder so assets don't mix in the Media Library.
 */

import crypto from 'node:crypto';
import { MediaAsset, connectMongo } from './db-mongo.mjs';

const CLOUD_NAME   = process.env.CLOUDINARY_CLOUD_NAME  || 'rjznvgvr';
const API_KEY      = process.env.CLOUDINARY_API_KEY     || '737762273393889';
const API_SECRET   = process.env.CLOUDINARY_API_SECRET  || 'lxu1HLt4T_viGmIBRl4WR13bxv0';

function assertConfig() {
  if (!CLOUD_NAME || !API_KEY || !API_SECRET) {
    throw new Error('Cloudinary env vars (CLOUDINARY_CLOUD_NAME / API_KEY / API_SECRET) are not set.');
  }
}

// ── Signed upload parameters for browser-direct upload ────────────────────
export function getSignedUploadParams(folder = 'aqzs_rexu/misc', uploadedBy = 'unknown') {
  assertConfig();
  const timestamp = Math.floor(Date.now() / 1000);
  const paramsToSign = {
    folder,
    timestamp,
    upload_preset: undefined, // not using preset — using signed upload
    tags: `aqzs,${uploadedBy}`,
    // Restrict what the client can upload
    allowed_formats: 'jpg,jpeg,png,webp,svg,gif',
    max_file_size: 5_000_000,  // 5 MB hard limit on Cloudinary side
  };

  // Build the string Cloudinary uses for HMAC-SHA1 signature
  const sigString = Object.keys(paramsToSign)
    .filter(k => paramsToSign[k] !== undefined)
    .sort()
    .map(k => `${k}=${paramsToSign[k]}`)
    .join('&');

  const signature = crypto
    .createHash('sha256')
    .update(sigString + API_SECRET)
    .digest('hex');

  return {
    cloudName:  CLOUD_NAME,
    apiKey:     API_KEY,
    timestamp,
    folder,
    signature,
    tags:       paramsToSign.tags,
    uploadUrl:  `https://api.cloudinary.com/v1_1/${CLOUD_NAME}/image/upload`,
  };
}

// ── Confirm upload — save to MongoDB after client signals success ──────────
export async function confirmUpload({ publicId, secureUrl, format, width, height, bytes, folder, uploadedBy, linkedTo }) {
  assertConfig();
  await connectMongo();

  const asset = await MediaAsset.findOneAndUpdate(
    { publicId },
    {
      publicId,
      secureUrl,
      resourceType: 'image',
      format:  format  || null,
      width:   width   || null,
      height:  height  || null,
      bytes:   bytes   || null,
      folder:  folder  || 'aqzs/misc',
      uploadedBy,
      linkedTo: linkedTo || { kind: 'other', id: null },
      isArchived: false,
    },
    { upsert: true, new: true }
  );

  return asset;
}

// ── Delete from Cloudinary + mark archived in MongoDB ─────────────────────
export async function deleteAsset(publicId, uploadedBy) {
  assertConfig();

  // Call Cloudinary destroy API
  const timestamp = Math.floor(Date.now() / 1000);
  const sigString = `public_id=${publicId}&timestamp=${timestamp}${API_SECRET}`;
  const signature = crypto.createHash('sha256').update(sigString).digest('hex');

  const formData = new URLSearchParams({
    public_id: publicId,
    signature,
    api_key: API_KEY,
    timestamp: String(timestamp),
  });

  const response = await fetch(
    `https://api.cloudinary.com/v1_1/${CLOUD_NAME}/image/destroy`,
    { method: 'POST', body: formData }
  );
  const result = await response.json();

  // Mark archived in MongoDB regardless (even if already deleted on Cloudinary)
  await connectMongo();
  await MediaAsset.findOneAndUpdate({ publicId }, { isArchived: true, uploadedBy });

  return result; // { result: 'ok' } or { result: 'not found' }
}

// ── Generate a Cloudinary delivery URL with transforms ────────────────────
export function cdnUrl(publicId, transforms = 'f_auto,q_auto,w_800') {
  if (!CLOUD_NAME || !publicId) return null;
  return `https://res.cloudinary.com/${CLOUD_NAME}/image/upload/${transforms}/${publicId}`;
}
