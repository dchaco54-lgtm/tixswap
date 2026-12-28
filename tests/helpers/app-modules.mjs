// Carga módulos de la app resolviendo alias "@/..." con módulos reales ya cargados.
import path from "node:path";
import { loadModule } from "./module-loader.mjs";

const root = process.cwd();
const abs = (p) => path.join(root, p);

export async function loadIdentity() {
  return loadModule(abs("lib/identity.js"));
}

export async function loadValidations() {
  const identity = await loadIdentity();
  const passwordPolicy = await loadModule(abs("lib/security/passwordPolicy.js"));
  const validations = await loadModule(abs("lib/validations.js"), {
    stubs: {
      "@/lib/identity": identity,
      "@/lib/security/passwordPolicy": passwordPolicy,
    },
  });
  return { identity, passwordPolicy, validations };
}

export async function loadProfileCompletion() {
  const { identity, validations } = await loadValidations();
  const profileCompletion = await loadModule(abs("lib/profileCompletion.js"), {
    stubs: { "@/lib/identity": identity, "@/lib/validations": validations },
  });
  return { identity, validations, profileCompletion };
}

export async function loadProfileCompletionServer() {
  const deps = await loadProfileCompletion();
  const server = await loadModule(abs("lib/profileCompletionServer.js"), {
    stubs: {
      "@/lib/identity": deps.identity,
      "@/lib/validations": deps.validations,
      "@/lib/profileCompletion": deps.profileCompletion,
    },
  });
  return { ...deps, server };
}

export async function loadBankValidation() {
  return loadModule(abs("lib/security/bankValidation.js"));
}

export async function loadPayoutEligibility() {
  const identity = await loadIdentity();
  const eligibility = await loadModule(abs("lib/payouts/sellerPayoutEligibility.js"), {
    stubs: { "@/lib/identity": identity },
  });
  return { identity, eligibility };
}

export function nextServerStub() {
  return {
    NextResponse: {
      json(body, init = {}) {
        return { type: "json", body, status: init.status ?? 200 };
      },
    },
  };
}

/**
 * Doble mínimo de Supabase. `handler(op)` recibe
 * { table, action, payload, filters, selectArgs, options } y retorna { data, error }.
 * Todas las operaciones quedan registradas en `calls`.
 */
export function createSupabaseDouble(handler, { user = null } = {}) {
  const calls = [];
  const client = {
    calls,
    auth: {
      async getUser() {
        return user
          ? { data: { user }, error: null }
          : { data: { user: null }, error: { message: "no user" } };
      },
    },
    from(table) {
      const op = { table, action: "select", payload: null, filters: [], options: null, returning: false };
      const builder = {
        select(...args) {
          if (op.action === "select") op.selectArgs = args;
          else op.returning = true;
          return builder;
        },
        insert(payload) { op.action = "insert"; op.payload = payload; return builder; },
        update(payload) { op.action = "update"; op.payload = payload; return builder; },
        upsert(payload, options) { op.action = "upsert"; op.payload = payload; op.options = options; return builder; },
        eq(c, v) { op.filters.push(["eq", c, v]); return builder; },
        neq(c, v) { op.filters.push(["neq", c, v]); return builder; },
        in(c, v) { op.filters.push(["in", c, v]); return builder; },
        is(c, v) { op.filters.push(["is", c, v]); return builder; },
        or(v) { op.filters.push(["or", v]); return builder; },
        limit() { return builder; },
        order() { return builder; },
        async maybeSingle() { op.mode = "maybeSingle"; calls.push(op); return handler(op); },
        async single() { op.mode = "single"; calls.push(op); return handler(op); },
        then(resolve, reject) {
          op.mode = "many";
          calls.push(op);
          return Promise.resolve(handler(op)).then(resolve, reject);
        },
      };
      return builder;
    },
  };
  return client;
}

export function filterValue(op, column, kind = "eq") {
  const f = op.filters.find(([k, c]) => k === kind && c === column);
  return f ? f[2] : undefined;
}
