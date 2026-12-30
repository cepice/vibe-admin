import { route } from "./routes.js";
import { failure, PublicError } from "./auth.js";
import { secureResponse } from "./preview.js";
import { requestBudget } from "./budget.js";
import { json } from "./http.js";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    let response;
    try {
      response = await route(request, Object.assign(Object.create(env), { budget: requestBudget() }), url);
    } catch (err) {
      response = json(failure(err), err instanceof PublicError ? err.status : 500);
    }
    return secureResponse(url, response);
  },
};
