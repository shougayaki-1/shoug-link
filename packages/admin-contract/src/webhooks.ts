import { z } from 'zod';
import { linkId } from './links.js';

// Click notifications remain off. Test deliveries have no link or subscriber.
export const subscription=z.enum(['link.created','link.updated','link.deleted','link.expired',
  'link.limit_reached','link.unhealthy','link.recovered']);
const eventType=subscription.or(z.literal('webhook.test'));
const stamp=z.iso.datetime({precision:3});
const revision=z.number().int().positive();
const envelope={schemaVersion:z.literal(1),eventId:linkId,deliveryId:linkId,occurredAt:stamp};
export const webhookEvent=z.union([
  z.strictObject({...envelope,event:subscription,linkId,revision}),
  z.strictObject({...envelope,event:z.literal('webhook.test')}),
]);
const name=z.string().trim().min(1).max(80).regex(/^[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+$/);
const events=subscription.array().min(1).max(subscription.options.length)
  .refine(items=>new Set(items).size===items.length);
const signingSecret=z.string().regex(/^[a-f0-9]{64}$/).meta({writeOnly:true,description:'32 random bytes encoded as lower-case hex'});
export const createWebhook=z.strictObject({
  name,events,endpoint:z.string().min(1).max(2048).meta({writeOnly:true}),signingSecret,enabled:z.boolean().optional(),
});
export const editWebhook=z.strictObject({name:name.optional(),events:events.optional(),enabled:z.boolean().optional()})
  .refine(input=>Object.keys(input).length>0);
export const rotateWebhook=z.strictObject({signingSecret});
export const webhook=z.strictObject({
  id:linkId,name,events,host:z.string().min(1).max(253),enabled:z.boolean(),revision,
  generation:revision,etag:z.string(),createdAt:stamp,updatedAt:stamp,
});
export const webhookReceipt=z.strictObject({id:linkId,revision});
export const deliveryReceipt=z.strictObject({deliveryId:linkId,eventId:linkId,webhookId:linkId});
export const deliveryFailure=z.enum(['timeout','upstream','rejected','redirect','oversize','invalid-response','lease-expired','configuration']);
export const delivery=z.strictObject({
  id:linkId,webhookId:linkId,eventId:linkId,event:eventType,status:z.enum(['queued','running','delivered','failed','cancelled']),
  attempts:z.number().int().min(0).max(6),totalAttempts:z.number().int().nonnegative(),
  nextRetryAt:stamp.nullable(),lastError:deliveryFailure.nullable(),statusCode:z.number().int().min(100).max(599).nullable(),
  createdAt:stamp,updatedAt:stamp,canRetry:z.boolean(),
});
const nextCursor=z.string().min(1).max(140).nullable();
export const webhookPage=z.strictObject({items:webhook.array().max(200),nextCursor});
export const deliveryPage=z.strictObject({items:delivery.array().max(200),nextCursor});

export type Subscription=z.output<typeof subscription>;
export type WebhookEvent=z.output<typeof webhookEvent>;
export type Webhook=z.output<typeof webhook>;
export type Delivery=z.output<typeof delivery>;
export type DeliveryFailure=z.output<typeof deliveryFailure>;
