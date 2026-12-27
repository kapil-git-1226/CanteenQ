import { mkdir, readFile, writeFile } from 'node:fs/promises';
import * as contracts from '@canteenq/contracts';
import { format, resolveConfig } from 'prettier';
import { z } from 'zod';
import { ROUTES, type GatewayRoute } from '../services/api-gateway/src/routes/table.js';

function schema(input: z.ZodType) {
  const body = z.toJSONSchema(input, { io: 'input', target: 'draft-07' });
  delete body.$schema;
  return body;
}

function json(body: object) {
  return { 'application/json': { schema: body } };
}

const data = (value: z.ZodType) =>
  z.object({
    success: z.literal(true),
    data: value,
    meta: z.record(z.string(), z.unknown()).optional(),
  });
const placedOrder = data(z.object({ order: contracts.orderDtoSchema }));
const session = data(contracts.authSessionSchema);
const requestSchemas: Record<string, z.ZodType> = {
  'post /auth/register': contracts.registerRequestSchema,
  'post /auth/login': contracts.loginRequestSchema,
  'post /admin/staff': contracts.createStaffRequestSchema,
  'patch /admin/users/:id/block': contracts.blockUserRequestSchema,
  'post /outlets': contracts.createOutletRequestSchema,
  'patch /outlets/:id': contracts.updateOutletRequestSchema,
  'post /menu': contracts.createMenuItemRequestSchema,
  'patch /menu/:id': contracts.updateMenuItemRequestSchema,
  'patch /menu/:id/availability': contracts.availabilityPatchRequestSchema,
  'patch /menu/:id/stock': contracts.stockPatchRequestSchema,
  'put /outlets/:id/slot-config': contracts.updateSlotConfigRequestSchema,
  'post /outlets/:id/slots/generate': contracts.generateSlotsRequestSchema,
  'patch /slots/:id': contracts.patchSlotRequestSchema,
  'post /orders': contracts.checkoutRequestSchema,
  'post /orders/pickup-recommendation': contracts.pickupRecommendationRequestSchema,
  'patch /orders/:id/status': contracts.orderStatusChangeRequestSchema,
  'post /staff/orders/verify-pickup': contracts.pickupLookupSchema,
  'post /staff/orders/:id/pickup': contracts.pickupRequestSchema,
  'post /staff/orders/:id/counter-payment': contracts.counterPaymentRequestSchema,
  'post /payments/webhook': z.object({}).passthrough(),
};
const responseSchemas: Record<string, z.ZodType> = {
  'post /auth/register': session,
  'post /auth/login': session,
  'post /auth/refresh': session,
  'get /outlets': data(contracts.outletDtoSchema.array()),
  'get /outlets/:id/menu': data(contracts.menuItemDtoSchema.array()),
  'get /outlets/:id/slots': data(contracts.slotDtoSchema.array()),
  'get /outlets/:id/slot-config': data(contracts.slotConfigDtoSchema),
  'post /orders': data(contracts.checkoutAcceptedSchema),
  'post /orders/pickup-recommendation': data(contracts.pickupRecommendationSchema),
  'get /orders/mine': data(contracts.orderDtoSchema.array()),
  'get /orders/:id': placedOrder,
  'post /orders/:id/cancel': placedOrder,
  'patch /orders/:id/status': placedOrder,
  'get /staff/orders': data(contracts.orderDtoSchema.array()),
  'post /staff/orders/:id/pickup': placedOrder,
  'post /staff/orders/:id/counter-payment': placedOrder,
  'get /display/outlets/:outletId/tokens': data(contracts.displayBoardSchema),
  'get /public/menu': z.object({
    outlet: z.string().nullable(),
    items: z.array(z.object({ name: z.string(), pricePaise: z.number().int() })),
  }),
};
const querySchemas: Record<string, z.ZodType> = {
  'get /outlets': contracts.outletListQuerySchema,
  'get /outlets/:id/menu': contracts.menuQuerySchema,
  'get /outlets/:id/slots': contracts.slotListQuerySchema,
  'get /orders/mine': contracts.orderListQuerySchema,
  'get /staff/orders': contracts.staffOrderQuerySchema,
  'get /admin/users': contracts.listUsersQuerySchema,
};
const created = new Set([
  'post /auth/register',
  'post /admin/staff',
  'post /outlets',
  'post /menu',
]);
const accepted = new Set([
  'post /orders',
  'post /orders/:id/cancel',
  'post /payments/orders/:orderId/retry',
]);
const routes: GatewayRoute[] = [
  { method: 'get', path: '/api/v1/health', service: 'auth', auth: 'none', limiter: 'general' },
  ...ROUTES,
];
const paths: Record<string, Record<string, object>> = {};
for (const route of routes) {
  const slug = route.path.slice('/api/v1'.length);
  const id = `${route.method} ${slug}`;
  const path = route.path.replace(/:(\w+)/g, '{$1}');
  const parameters: object[] = [...route.path.matchAll(/:(\w+)/g)].map((match) => ({
    name: match[1],
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }));
  const querySchema =
    querySchemas[id] ??
    (slug.startsWith('/admin/analytics/') && !slug.endsWith('/status')
      ? contracts.analyticsQuerySchema
      : undefined);
  if (querySchema) {
    const query = schema(querySchema);
    for (const [name, property] of Object.entries(query.properties ?? {})) {
      parameters.push({
        name,
        in: 'query',
        required: query.required?.includes(name) ?? false,
        schema: property,
      });
    }
  }
  if (id === 'post /orders') {
    parameters.push({
      name: 'Idempotency-Key',
      in: 'header',
      required: true,
      schema: schema(contracts.idempotencyKeySchema),
    });
  }
  const success = accepted.has(id) ? '202' : created.has(id) ? '201' : '200';
  const response = responseSchemas[id] ?? data(z.unknown());
  (paths[path] ??= {})[route.method] = {
    tags: [slug === '/health' ? 'gateway' : route.service],
    summary: id,
    security:
      id === 'post /payments/webhook'
        ? [{ webhookSignature: [] }]
        : id === 'post /auth/refresh'
          ? [{ refreshCookie: [] }]
          : route.auth === 'bearer'
            ? [{ bearer: [] }]
            : [],
    ...(parameters.length ? { parameters } : {}),
    ...(requestSchemas[id]
      ? { requestBody: { required: true, content: json(schema(requestSchemas[id])) } }
      : {}),
    responses: {
      [success]: {
        description: success === '202' ? 'Accepted for asynchronous processing' : 'Success',
        content: json(schema(response)),
      },
      default: { description: 'API error', content: json({ $ref: '#/components/schemas/Error' }) },
    },
  };
}

const openapi = {
  openapi: '3.1.0',
  info: {
    title: 'CanteenQ gateway',
    version: '1.0.0',
    description:
      'Public gateway routes. Backend services also enforce role, ownership, and outlet scope.',
  },
  paths,
  components: {
    securitySchemes: {
      bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      refreshCookie: { type: 'apiKey', in: 'cookie', name: contracts.REFRESH_COOKIE_NAME },
      webhookSignature: {
        type: 'apiKey',
        in: 'header',
        name: 'x-razorpay-signature',
        description: 'Provider signature of the raw request body.',
      },
    },
    schemas: { Error: schema(contracts.apiErrorSchema) },
  },
};

const channels: Record<string, object> = {};
const operations: Record<string, object> = {};
const messages: Record<string, object> = {};
for (const message of contracts.messageSchema.options) {
  const payload = schema(message);
  const kind = message.shape.kind.value;
  const type = message.shape.type.value;
  const id = type.replaceAll('.', '_');
  const exchange = kind === 'command' ? contracts.EXCHANGES.commands : contracts.EXCHANGES.events;
  channels[id] = {
    address: type,
    messages: { [id]: { $ref: `#/components/messages/${id}` } },
    bindings: {
      amqp: {
        is: 'routingKey',
        exchange: { name: exchange, type: kind === 'command' ? 'direct' : 'topic', durable: true },
      },
    },
  };
  operations[`publish_${id}`] = { action: 'send', channel: { $ref: `#/channels/${id}` } };
  messages[id] = { name: type, contentType: 'application/json', payload };
}
const asyncapi = {
  asyncapi: '3.0.0',
  info: {
    title: 'CanteenQ broker contracts',
    version: '1.0.0',
    description:
      'Versioned command and event envelopes published by CanteenQ services. Delivery is at least once.',
  },
  defaultContentType: 'application/json',
  channels,
  operations,
  components: { messages },
};

for (const [file, spec] of [
  ['openapi', openapi],
  ['asyncapi', asyncapi],
] as const) {
  const path = `docs/api/${file}.json`;
  const content = await format(JSON.stringify(spec), {
    ...(await resolveConfig(path)),
    filepath: path,
  });
  if (process.argv.includes('--check')) {
    if ((await readFile(path, 'utf8')).replaceAll('\r\n', '\n') !== content) {
      throw new Error(`${path} is stale. Run npm run api:generate.`);
    }
  } else {
    await mkdir('docs/api', { recursive: true });
    await writeFile(path, content);
  }
  console.log(`${file} verified`);
}
