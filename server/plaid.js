/**
 * @file Defines the connection to the Plaid client.
 */

const forEach = require('lodash/forEach');
const { PlaidClient, PlaidEnvironment, PlaidError } = require('plaid');

const {
  createPlaidApiEvent,
  retrieveItemByPlaidAccessToken,
} = require('./db/queries');

// Your Plaid API keys and secrets are loaded as environment variables.
// They are set in your `.env` file. See the repo README for more info.
const {
  PLAID_CLIENT_ID,
  PLAID_ENV,
  PLAID_SECRET_PRODUCTION,
  PLAID_SECRET_SANDBOX,
} = process.env;

// The Plaid secret is unique per environment.
const PLAID_SECRET =
  PLAID_ENV === 'production' ? PLAID_SECRET_PRODUCTION : PLAID_SECRET_SANDBOX;

// We want to log requests to / responses from the Plaid API (via the Plaid client), as this data
// can be useful for troubleshooting.

/**
 * Logging function for Plaid client methods that use an access_token as an argument. Associates
 * the Plaid API event log entry with the item and user the request is for.
 *
 * @param {string} clientMethod the name of the Plaid client method called.
 * @param {Array} clientMethodArgs the arguments passed to the Plaid client method.
 * @param {Object} response the response from the Plaid client.
 */
const defaultLogger = async (clientMethod, clientMethodArgs, response) => {
  const accessToken = clientMethodArgs[0].access_token;
  const item = await retrieveItemByPlaidAccessToken(accessToken);

  // Handle case where item has been deleted but webhooks are still being received
  const itemId = item?.id;
  const userId = item?.user_id;

  await createPlaidApiEvent(
    itemId,
    userId,
    clientMethod,
    clientMethodArgs,
    response
  );
};

/**
 * Logging function for Plaid client methods that do not use access_token as an argument. These
 * Plaid API event log entries will not be associated with an item or user.
 *
 * @param {string} clientMethod the name of the Plaid client method called.
 * @param {Array} clientMethodArgs the arguments passed to the Plaid client method.
 * @param {Object} response the response from the Plaid client.
 */
const noAccessTokenLogger = async (
  clientMethod,
  clientMethodArgs,
  response
) => {
  await createPlaidApiEvent(
    undefined,
    undefined,
    clientMethod,
    clientMethodArgs,
    response
  );
};

// Plaid client methods used in this app, mapped to the SDK resource and method they call and
// their appropriate logging functions.

const clientMethodLoggingFns = {
  accountsGet: ['accounts', 'get', defaultLogger],
  institutionsGet: ['institutions', 'get', noAccessTokenLogger],
  institutionsGetById: ['institutions', 'getById', noAccessTokenLogger],
  itemPublicTokenExchange: ['item', 'exchangePublicToken', noAccessTokenLogger],
  itemRemove: ['item', 'remove', defaultLogger],
  linkTokenCreate: ['link', 'createToken', noAccessTokenLogger],
  linkTokenGet: ['link', 'getToken', noAccessTokenLogger],
  transactionsSync: ['transactions', 'sync', defaultLogger],
  transactionsRefresh: ['transactions', 'refresh', defaultLogger],
  sandboxItemResetLogin: ['sandbox', 'resetItemLogin', defaultLogger],
  userCreate: ['user', 'create', noAccessTokenLogger],
};
// Wrapper for the Plaid client. This allows us to easily log data for all Plaid client requests.
class PlaidClientWrapper {
  constructor() {
    // Initialize the Plaid client.

    this.client = new PlaidClient({
      environment:
        PLAID_ENV === 'production'
          ? PlaidEnvironment.Production
          : PlaidEnvironment.Sandbox,
      clientId: PLAID_CLIENT_ID,
      secret: PLAID_SECRET,
      version: '2020-09-14',
    });

    // Wrap the Plaid client methods to add a logging function.
    forEach(clientMethodLoggingFns, ([resource, method, logFn], name) => {
      this[name] = this.createWrappedClientMethod(
        name,
        resource,
        method,
        logFn
      );
    });
  }

  // Allows us to log API request data for troubleshooting purposes.
  createWrappedClientMethod(clientMethod, resource, method, log) {
    return async (...args) => {
      try {
        const result = await this.client[resource][method](...args);
        // Paginated methods (institutions.get) resolve to a Page; return the
        // underlying response body like every other method.
        const res =
          typeof result?.getNextPage === 'function' ? result.response : result;
        await log(clientMethod, args, res);
        return res;
      } catch (err) {
        // Non-HTTP failures (network errors, timeouts) have no Plaid error body;
        // guard so logging never masks the real error.
        await log(
          clientMethod,
          args,
          (err instanceof PlaidError && err.body) || { message: err.message }
        );
        throw err;
      }
    };
  }
}

module.exports = new PlaidClientWrapper();
