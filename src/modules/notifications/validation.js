import { z } from 'zod';

export const subscribeSchema = z
  .object({
    subscription: z
      .object({
        endpoint: z.string().trim().url('رابط الاشتراك غير صالح').max(1024),
        keys: z
          .object({
            p256dh: z.string().trim().min(1).max(512),
            auth: z.string().trim().min(1).max(256),
          })
          .strict(),
        expirationTime: z.number().nullable().optional(),
      })
      .strict(),
  })
  .strict();

export const unsubscribeSchema = z
  .object({
    endpoint: z.string().trim().url('رابط الاشتراك غير صالح').max(1024),
  })
  .strict();
