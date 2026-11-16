import mongoose from 'mongoose';

const keysSchema = new mongoose.Schema(
  {
    p256dh: { type: String, required: true, maxlength: 512 },
    auth: { type: String, required: true, maxlength: 256 },
  },
  { _id: false },
);

/**
 * One browser/device that agreed to receive Web Push messages. The endpoint is
 * the unique identity Chrome gives us; the keys encrypt the payload.
 */
const pushSubscriptionSchema = new mongoose.Schema(
  {
    admin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    endpoint: { type: String, required: true, unique: true, maxlength: 1024 },
    keys: { type: keysSchema, required: true },
    userAgent: { type: String, default: '', maxlength: 400 },
    lastSuccessAt: { type: Date, default: null },
    failureCount: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true, versionKey: false },
);

export const PushSubscription = mongoose.model('PushSubscription', pushSubscriptionSchema);
