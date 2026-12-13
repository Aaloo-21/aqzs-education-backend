/**
 * AQZS Education — MongoDB Connection (Mongoose)
 * Used for media metadata, upload records, and audit trails stored in MongoDB.
 * PostgreSQL (Prisma) remains the primary relational store.
 * MongoDB Atlas free tier (512 MB) holds:
 *   - MediaAsset   : every Cloudinary upload record
 *   - UploadSession: tracks multi-part upload progress
 *   - PublisherLog : lightweight append-only publisher activity feed
 */

import mongoose from 'mongoose';

const MONGO_URI = process.env.MONGODB_URI || '';

let _conn = null;
let _connPromise = null;

export async function connectMongo() {
  if (_conn && mongoose.connection.readyState === 1) return _conn;
  if (_connPromise) return _connPromise;
  if (!MONGO_URI) {
    console.warn('[MongoDB] MONGODB_URI not set — MongoDB features disabled.');
    return null;
  }
  _connPromise = mongoose.connect(MONGO_URI, {
    dbName: process.env.MONGODB_DB_NAME || 'aqzs_media',
    maxPoolSize: 5,
    serverSelectionTimeoutMS: 5000,
  }).then((conn) => {
    _conn = conn;
    console.log('[MongoDB] Connected to Atlas cluster:', mongoose.connection.host);
    return _conn;
  }).catch((err) => {
    _connPromise = null;
    console.error('[MongoDB] Connection failed:', err.message);
    return null;
  });
  return _connPromise;
}

// ── Schemas ────────────────────────────────────────────────────────────────

const MediaAssetSchema = new mongoose.Schema(
  {
    // Cloudinary identifiers
    publicId:      { type: String, required: true, unique: true, index: true },
    secureUrl:     { type: String, required: true },
    resourceType:  { type: String, enum: ['image', 'video', 'raw'], default: 'image' },
    format:        { type: String },           // jpg | png | webp | pdf
    width:         { type: Number },
    height:        { type: Number },
    bytes:         { type: Number },
    folder:        { type: String, index: true }, // e.g. 'aqzs/questions' | 'aqzs/banners'

    // AQZS context
    uploadedBy:    { type: String, required: true }, // publisher userId
    linkedTo:      {
      kind: { type: String, enum: ['question', 'mock_test', 'announcement', 'banner', 'other'], default: 'other' },
      id:   { type: String },
    },
    tags:          [String],
    isArchived:    { type: Boolean, default: false },
  },
  { timestamps: true }
);

const UploadSessionSchema = new mongoose.Schema(
  {
    sessionId:   { type: String, required: true, unique: true },
    uploadedBy:  { type: String, required: true },
    fileName:    { type: String },
    mimeType:    { type: String },
    folder:      { type: String },
    status:      { type: String, enum: ['pending', 'completed', 'failed'], default: 'pending' },
    publicId:    { type: String },   // filled on completion
    secureUrl:   { type: String },
    errorMsg:    { type: String },
    expiresAt:   { type: Date, default: () => new Date(Date.now() + 30 * 60_000) }, // 30 min TTL
  },
  { timestamps: true }
);
UploadSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 }); // auto-delete expired sessions

const PublisherLogSchema = new mongoose.Schema(
  {
    actorId:      { type: String, required: true, index: true },
    actorRole:    { type: String },
    action:       { type: String, required: true },
    resourceType: { type: String },
    resourceId:   { type: String },
    summary:      { type: String },
    meta:         { type: mongoose.Schema.Types.Mixed },
  },
  { timestamps: true }
);
PublisherLogSchema.index({ createdAt: -1 });

// ── Models (safe re-use across hot reloads) ────────────────────────────────

export const MediaAsset =
  mongoose.models.MediaAsset || mongoose.model('MediaAsset', MediaAssetSchema);

export const UploadSession =
  mongoose.models.UploadSession || mongoose.model('UploadSession', UploadSessionSchema);

export const PublisherLog =
  mongoose.models.PublisherLog || mongoose.model('PublisherLog', PublisherLogSchema);
