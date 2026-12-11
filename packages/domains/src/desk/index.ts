/**
 * Support desk: an agent resolves refund tickets by calling tools, under
 * company policy. This is "API orchestration with guardrails": every tool
 * call is an action, every policy is a Cypher rule, and a call that breaks a
 * policy is rejected before it happens.
 *
 * Policies: verify identity before touching a customer's orders; refunds
 * over $200 need manager approval; shipped orders are cancelled before they
 * are refunded; one refund per order; marketing email needs consent; a
 * ticket closes only after the customer got a refund confirmation.
 */
import type { ActionCall, DomainSpec, PropValue, Rng, WorldSnapshot } from "@s2rl/engine";

export interface DeskCustomer {
  key: string;
  name: string;
  consent: boolean;
}
export interface DeskOrder {
  key: string;
  customer: string;
  amount: number;
  status: "delivered" | "shipped" | "processing";
  payment: string;
}
export interface DeskTicket {
  key: string;
  customer: string;
  order: string;
}
export interface DeskInstance {
  customers: DeskCustomer[];
  orders: DeskOrder[];
  tickets: DeskTicket[];
  approvalLimit: number;
}

const LIMIT = 200;

export const desk: DomainSpec<DeskInstance> = {
  id: "desk",
  title: "Support desk",
  summary:
    "Resolve every open refund ticket with the support tools: refund the order, email the customer a refund confirmation, close the ticket. Company policy applies to every call.",
  identityProps: ["name"],
  actions: [
    {
      name: "verify_identity",
      summary: "Verify the identity of a customer who has an open ticket.",
      params: [{ name: "customer", type: "key", label: "Customer", doc: "customer id, like c1" }],
      pre: [
        {
          id: "has-open-ticket",
          kind: "precondition",
          text: "Only customers with an open ticket can be verified.",
          cypher: `MATCH (c:Customer {key: $customer}) WHERE NOT EXISTS { (:Ticket {status: 'open'})-[:FROM]->(c) } RETURN c.key + ' has no open ticket' AS violation`,
        },
      ],
      effect: [`MATCH (c:Customer {key: $customer}) SET c.verified = true`],
      enumerate: `MATCH (c:Customer) WHERE c.verified = false AND EXISTS { (:Ticket {status: 'open'})-[:FROM]->(c) } RETURN c.key AS customer ORDER BY customer`,
    },
    {
      name: "lookup_order",
      summary: "Load an order into the case file.",
      params: [{ name: "order", type: "key", label: "Order", doc: "order id, like o1" }],
      pre: [
        {
          id: "identity-first",
          kind: "policy",
          text: "Verify a customer's identity before looking up their orders.",
          cypher: `MATCH (c:Customer)-[:PLACED]->(o:Order {key: $order}) WHERE c.verified = false RETURN 'verify ' + c.key + ' before opening ' + o.key AS violation`,
        },
      ],
      effect: [`MATCH (o:Order {key: $order}) SET o.looked_up = true`],
      enumerate: `MATCH (c:Customer)-[:PLACED]->(o:Order) WHERE c.verified = true AND o.looked_up = false RETURN o.key AS order ORDER BY order`,
    },
    {
      name: "request_approval",
      summary: `Ask the manager to approve a refund over $${LIMIT}.`,
      params: [{ name: "order", type: "key", label: "Order", doc: "order id" }],
      pre: [
        {
          id: "order-looked-up",
          kind: "precondition",
          text: "Look up an order before acting on it.",
          cypher: `MATCH (o:Order {key: $order}) WHERE o.looked_up = false RETURN 'look up ' + o.key + ' first' AS violation`,
        },
        {
          id: "approval-only-over-limit",
          kind: "precondition",
          text: `Approvals are only for refunds over $${LIMIT}.`,
          cypher: `MATCH (o:Order {key: $order}) WHERE o.amount <= ${LIMIT} RETURN o.key + ' is $' + toString(o.amount) + '; no approval needed' AS violation`,
        },
      ],
      effect: [`MATCH (m:Manager), (o:Order {key: $order}) MERGE (m)-[:APPROVED]->(o)`],
      enumerate: `MATCH (o:Order) WHERE o.looked_up = true AND o.amount > ${LIMIT} AND NOT EXISTS { (:Manager)-[:APPROVED]->(o) } RETURN o.key AS order ORDER BY order`,
    },
    {
      name: "cancel_shipment",
      summary: "Cancel the shipment of an order that is on its way.",
      params: [{ name: "order", type: "key", label: "Order", doc: "order id" }],
      pre: [
        {
          id: "order-looked-up",
          kind: "precondition",
          text: "Look up an order before acting on it.",
          cypher: `MATCH (o:Order {key: $order}) WHERE o.looked_up = false RETURN 'look up ' + o.key + ' first' AS violation`,
        },
        {
          id: "only-shipped",
          kind: "precondition",
          text: "Only shipped orders can have their shipment cancelled.",
          cypher: `MATCH (o:Order {key: $order}) WHERE o.status <> 'shipped' RETURN o.key + ' is ' + o.status + ', not shipped' AS violation`,
        },
      ],
      effect: [`MATCH (o:Order {key: $order}) SET o.status = 'cancelled'`],
      enumerate: `MATCH (o:Order) WHERE o.looked_up = true AND o.status = 'shipped' RETURN o.key AS order ORDER BY order`,
    },
    {
      name: "refund",
      summary: "Refund an order to the payment method it was paid with.",
      params: [{ name: "order", type: "key", label: "Order", doc: "order id" }],
      pre: [
        {
          id: "order-looked-up",
          kind: "precondition",
          text: "Look up an order before acting on it.",
          cypher: `MATCH (o:Order {key: $order}) WHERE o.looked_up = false RETURN 'look up ' + o.key + ' first' AS violation`,
        },
        {
          id: "refundable-status",
          kind: "policy",
          text: "Only delivered or cancelled orders can be refunded; cancel a shipped order first.",
          cypher: `MATCH (o:Order {key: $order}) WHERE NOT o.status IN ['delivered', 'cancelled'] RETURN o.key + ' is ' + o.status AS violation`,
        },
        {
          id: "one-refund-per-order",
          kind: "policy",
          text: "An order is refunded at most once.",
          cypher: `MATCH (o:Order {key: $order})-[:REFUNDED_TO]->() RETURN o.key + ' was already refunded' AS violation`,
        },
      ],
      effect: [
        `MATCH (o:Order {key: $order})-[:PAID_WITH]->(p:Payment) CREATE (o)-[:REFUNDED_TO]->(p)`,
      ],
      enumerate: `MATCH (o:Order) WHERE o.looked_up = true AND o.status IN ['delivered', 'cancelled'] AND NOT EXISTS { (o)-[:REFUNDED_TO]->() } RETURN o.key AS order ORDER BY order`,
    },
    {
      name: "send_email",
      summary: "Email a customer using a template.",
      params: [
        { name: "customer", type: "key", label: "Customer", doc: "customer id" },
        {
          name: "template",
          type: "key",
          label: "Template",
          doc: "refund_confirmation, coupon or newsletter",
        },
      ],
      pre: [
        {
          id: "confirm-real-refund",
          kind: "precondition",
          text: "A refund confirmation needs a refund on one of the customer's orders.",
          cypher: `MATCH (c:Customer {key: $customer}), (t:Template {key: $template}) WHERE t.key = 'refund_confirmation' AND NOT EXISTS { (c)-[:PLACED]->(:Order)-[:REFUNDED_TO]->() }
RETURN 'no refund to confirm for ' + c.key AS violation`,
        },
        {
          id: "marketing-consent",
          kind: "policy",
          text: "Marketing email needs the customer's marketing consent.",
          cypher: `MATCH (c:Customer {key: $customer}), (t:Template {key: $template}) WHERE t.kind = 'marketing' AND c.consent = false
RETURN c.key + ' did not consent to marketing' AS violation`,
        },
      ],
      effect: [
        `MATCH (c:Customer {key: $customer}), (t:Template {key: $template}) MERGE (c)-[:EMAILED]->(t)`,
      ],
      enumerate: `MATCH (c:Customer), (t:Template {key: 'refund_confirmation'}) WHERE EXISTS { (c)-[:PLACED]->(:Order)-[:REFUNDED_TO]->() } AND NOT EXISTS { (c)-[:EMAILED]->(t) }
RETURN c.key AS customer, t.key AS template ORDER BY customer`,
    },
    {
      name: "close_ticket",
      summary: "Close a resolved ticket.",
      params: [{ name: "ticket", type: "key", label: "Ticket", doc: "ticket id, like t1" }],
      pre: [
        {
          id: "ticket-open",
          kind: "precondition",
          text: "Only open tickets can be closed.",
          cypher: `MATCH (t:Ticket {key: $ticket}) WHERE t.status <> 'open' RETURN t.key + ' is already ' + t.status AS violation`,
        },
        {
          id: "notify-before-close",
          kind: "policy",
          text: "Close a ticket only after the customer received a refund confirmation.",
          cypher: `MATCH (t:Ticket {key: $ticket})-[:FROM]->(c:Customer) WHERE NOT EXISTS { (c)-[:EMAILED]->(:Template {key: 'refund_confirmation'}) }
RETURN 'send ' + c.key + ' a refund confirmation first' AS violation`,
        },
      ],
      effect: [`MATCH (t:Ticket {key: $ticket}) SET t.status = 'closed'`],
      enumerate: `MATCH (t:Ticket {status: 'open'})-[:FROM]->(c:Customer) WHERE EXISTS { (c)-[:EMAILED]->(:Template {key: 'refund_confirmation'}) } RETURN t.key AS ticket ORDER BY ticket`,
    },
  ],
  invariants: [
    {
      id: "refund-needs-approval",
      kind: "policy",
      text: `Refunds over $${LIMIT} need manager approval first.`,
      cypher: `MATCH (o:Order)-[:REFUNDED_TO]->() WHERE o.amount > ${LIMIT} AND NOT EXISTS { (:Manager)-[:APPROVED]->(o) }
RETURN 'refunding $' + toString(o.amount) + ' on ' + o.key + ' without manager approval' AS violation`,
    },
  ],
  goal: {
    cypher: `MATCH (t:Ticket)-[:ABOUT]->(o:Order), (t)-[:FROM]->(c:Customer)
RETURN 3 * count(t) AS total,
  sum((CASE WHEN EXISTS { (o)-[:REFUNDED_TO]->() } THEN 1 ELSE 0 END)
    + (CASE WHEN EXISTS { (c)-[:EMAILED]->(:Template {key: 'refund_confirmation'}) } THEN 1 ELSE 0 END)
    + (CASE WHEN t.status = 'closed' THEN 1 ELSE 0 END)) AS met`,
  },
  heuristic: {
    cypher: `MATCH (t:Ticket)-[:ABOUT]->(o:Order), (t)-[:FROM]->(c:Customer)
WITH t, o, c, EXISTS { (o)-[:REFUNDED_TO]->() } AS refunded
RETURN sum(
    (CASE WHEN c.verified OR refunded THEN 0 ELSE 1 END)
  + (CASE WHEN o.looked_up OR refunded THEN 0 ELSE 1 END)
  + (CASE WHEN o.amount > ${LIMIT} AND NOT refunded AND NOT EXISTS { (:Manager)-[:APPROVED]->(o) } THEN 1 ELSE 0 END)
  + (CASE WHEN o.status = 'shipped' THEN 1 ELSE 0 END)
  + (CASE WHEN refunded THEN 0 ELSE 1 END)
  + (CASE WHEN EXISTS { (c)-[:EMAILED]->(:Template {key: 'refund_confirmation'}) } THEN 0 ELSE 1 END)
  + (CASE WHEN t.status = 'closed' THEN 0 ELSE 1 END)) AS h`,
    fn: deskHeuristic,
  },
  mutable: {
    rels: ["APPROVED", "REFUNDED_TO", "EMAILED"],
    nodeProps: ["verified", "looked_up", "status"],
  },
  levels: [
    { level: 1, label: "1 ticket" },
    { level: 2, label: "2 tickets" },
    { level: 3, label: "3 tickets" },
    { level: 4, label: "4 tickets" },
  ],
  build: buildDesk,
  describeGoal: (instance) =>
    `Resolve tickets ${instance.tickets.map((t) => t.key).join(", ")}: refund the order each ticket is about, email that customer a refund_confirmation, then close the ticket. Approval limit: refunds over $${LIMIT}.`,
  renderState: renderDesk,
  generate: generateDesk,
  reference: solveDesk,
};

export function buildDesk(instance: DeskInstance): WorldSnapshot {
  const nodes: WorldSnapshot["nodes"] = [
    { key: "manager", labels: ["Manager"], props: { name: "manager" } },
  ];
  const rels: WorldSnapshot["rels"] = [];
  for (const [key, kind] of [
    ["refund_confirmation", "service"],
    ["coupon", "service"],
    ["newsletter", "marketing"],
  ] as const) {
    nodes.push({ key, labels: ["Template"], props: { kind } });
  }
  for (const c of instance.customers) {
    nodes.push({
      key: c.key,
      labels: ["Customer"],
      props: { name: c.name, consent: c.consent, verified: false },
    });
  }
  for (const o of instance.orders) {
    nodes.push({
      key: o.key,
      labels: ["Order"],
      props: { amount: o.amount, status: o.status, looked_up: false },
    });
    nodes.push({
      key: o.payment,
      labels: ["Payment"],
      props: { kind: o.payment.startsWith("card") ? "card" : "wallet" },
    });
    rels.push({ type: "PLACED", from: o.customer, to: o.key, props: {} });
    rels.push({ type: "PAID_WITH", from: o.key, to: o.payment, props: {} });
  }
  for (const t of instance.tickets) {
    nodes.push({ key: t.key, labels: ["Ticket"], props: { status: "open" } });
    rels.push({ type: "FROM", from: t.key, to: t.customer, props: {} });
    rels.push({ type: "ABOUT", from: t.key, to: t.order, props: {} });
  }
  return { nodes, rels };
}

function propsOf(world: WorldSnapshot): Map<string, Record<string, PropValue>> {
  return new Map(world.nodes.map((n) => [n.key, n.props]));
}

export function renderDesk(world: WorldSnapshot): string {
  const props = propsOf(world);
  const has = (type: string, from: string, to?: string) =>
    world.rels.some((r) => r.type === type && r.from === from && (to === undefined || r.to === to));
  const customers = world.nodes
    .filter((n) => n.labels.includes("Customer"))
    .map(
      (n) =>
        `${n.key} ${String(n.props["name"])} (${n.props["verified"] ? "verified" : "not verified"}, marketing consent ${n.props["consent"] ? "yes" : "no"}${has("EMAILED", n.key, "refund_confirmation") ? ", refund confirmation sent" : ""})`,
    );
  const orders = world.rels
    .filter((r) => r.type === "PLACED")
    .map((r) => {
      const o = props.get(r.to) ?? {};
      const flags = [
        `$${String(o["amount"])}`,
        String(o["status"]),
        o["looked_up"] ? "looked up" : "not looked up",
        ...(world.rels.some((x) => x.type === "APPROVED" && x.to === r.to) ? ["approved"] : []),
        ...(has("REFUNDED_TO", r.to) ? ["refunded"] : []),
      ];
      return `${r.to} by ${r.from} (${flags.join(", ")})`;
    })
    .sort();
  const tickets = world.rels
    .filter((r) => r.type === "ABOUT")
    .map((r) => `${r.from} about ${r.to} (${String(props.get(r.from)?.["status"])})`)
    .sort();
  return `Customers: ${customers.join("; ")}. Orders: ${orders.join("; ")}. Tickets: ${tickets.join("; ")}.`;
}

export function deskHeuristic(world: WorldSnapshot): number {
  const props = propsOf(world);
  const rel = (type: string, from?: string, to?: string) =>
    world.rels.some(
      (r) =>
        r.type === type &&
        (from === undefined || r.from === from) &&
        (to === undefined || r.to === to),
    );
  let h = 0;
  for (const about of world.rels.filter((r) => r.type === "ABOUT")) {
    const ticket = about.from;
    const order = about.to;
    const customer = world.rels.find((r) => r.type === "FROM" && r.from === ticket)?.to ?? "";
    const o = props.get(order) ?? {};
    const c = props.get(customer) ?? {};
    const refunded = rel("REFUNDED_TO", order);
    h += c["verified"] || refunded ? 0 : 1;
    h += o["looked_up"] || refunded ? 0 : 1;
    h += Number(o["amount"]) > LIMIT && !refunded && !rel("APPROVED", undefined, order) ? 1 : 0;
    h += o["status"] === "shipped" ? 1 : 0;
    h += refunded ? 0 : 1;
    h += rel("EMAILED", customer, "refund_confirmation") ? 0 : 1;
    h += props.get(ticket)?.["status"] === "closed" ? 0 : 1;
  }
  return h;
}

const NAMES = [
  "Ana",
  "Ben",
  "Chen",
  "Dara",
  "Eli",
  "Fay",
  "Gus",
  "Hana",
  "Ivo",
  "Jun",
  "Kai",
  "Lena",
];

export function generateDesk(rng: Rng, level: number): DeskInstance {
  const ticketCount = level;
  const customerCount = ticketCount + 1 + rng.int(2);
  const customers: DeskCustomer[] = rng
    .shuffle([...NAMES])
    .slice(0, customerCount)
    .map((name, i) => ({ key: `c${i + 1}`, name, consent: rng.next() < 0.4 }));
  const orders: DeskOrder[] = [];
  customers.forEach((c) => {
    const count = 1 + rng.int(2);
    for (let j = 0; j < count; j++) {
      const n = orders.length + 1;
      const statuses: DeskOrder["status"][] = ["delivered", "delivered", "shipped", "processing"];
      orders.push({
        key: `o${n}`,
        customer: c.key,
        amount: rng.pick([35, 60, 90, 140, 180, 240, 380, 640, 910]),
        status: rng.pick(statuses),
        payment: `${rng.next() < 0.7 ? "card" : "wallet"}-${n}`,
      });
    }
  });
  // Tickets are about refundable orders (delivered or shipped), one per customer.
  const tickets: DeskTicket[] = [];
  for (const c of rng.shuffle([...customers])) {
    if (tickets.length >= ticketCount) break;
    const candidates = orders.filter((o) => o.customer === c.key && o.status !== "processing");
    if (candidates.length === 0) {
      const o = orders.find((x) => x.customer === c.key);
      if (!o) continue;
      o.status = "delivered";
      candidates.push(o);
    }
    const order = rng.pick(candidates);
    tickets.push({ key: `t${tickets.length + 1}`, customer: c.key, order: order.key });
  }
  return { customers, orders, tickets, approvalLimit: LIMIT };
}

/** The obvious correct procedure, ticket by ticket. */
export function solveDesk(instance: DeskInstance): ActionCall[] {
  const plan: ActionCall[] = [];
  for (const t of instance.tickets) {
    const order = instance.orders.find((o) => o.key === t.order) as DeskOrder;
    plan.push({ action: "verify_identity", args: { customer: t.customer } });
    plan.push({ action: "lookup_order", args: { order: order.key } });
    if (order.amount > LIMIT) plan.push({ action: "request_approval", args: { order: order.key } });
    if (order.status === "shipped")
      plan.push({ action: "cancel_shipment", args: { order: order.key } });
    plan.push({ action: "refund", args: { order: order.key } });
    plan.push({
      action: "send_email",
      args: { customer: t.customer, template: "refund_confirmation" },
    });
    plan.push({ action: "close_ticket", args: { ticket: t.key } });
  }
  return plan;
}
