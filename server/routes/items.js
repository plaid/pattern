/**
 * @file Defines all routes for the Items route.
 */

const express = require('express');
const Boom = require('@hapi/boom');
const {
  retrieveItemById,
  retrieveItemByPlaidInstitutionId,
  retrieveAccountsByItemId,
  retrieveTransactionsByItemId,
  deleteItem,
  updateItemStatus,
} = require('../db/queries');
const { asyncWrapper } = require('../middleware');
const plaid = require('../plaid');
const {
  sanitizeAccounts,
  sanitizeItems,
  sanitizeTransactions,
  isValidItemStatus,
  validItemStatuses,
} = require('../util');
const updateTransactions = require('../update_transactions');
const exchangePublicToken = require('../exchange_public_token');
const addLinkSessionItems = require('../add_link_session_items');

const router = express.Router();

/**
 * First exchanges a public token for a private token via the Plaid API
 * and then stores the newly created item in the DB.
 *
 * @param {string} publicToken public token returned from the onSuccess call back in Link.
 * @param {string} institutionId the Plaid institution ID of the new item.
 * @param {string} userId the Plaid user ID of the active user.
 */
router.post(
  '/',
  asyncWrapper(async (req, res) => {
    const { publicToken, institutionId, userId } = req.body;
    // prevent duplicate items for the same institution per user.
    const existingItem = await retrieveItemByPlaidInstitutionId(
      institutionId,
      userId
    );
    if (existingItem)
      throw new Boom.Boom(
        'You have already linked an item at this institution.',
        {
          statusCode: 409,
        }
      );

    const newItem = await exchangePublicToken({
      publicToken,
      institutionId,
      userId,
      io: req.io,
    });

    res.json(sanitizeItems(newItem));
  })
);

/**
 * Stores the Items from a Multi-Item Link session. The client calls this when Link
 * finishes, as a fallback in case the SESSION_FINISHED webhook is missed; see
 * webhookHandlers/handleLinkWebhook.js for the main path.
 *
 * @param {string} linkToken the link token the session used.
 */
router.post(
  '/link-session',
  asyncWrapper(async (req, res) => {
    const { linkToken } = req.body;
    await addLinkSessionItems(linkToken, req.io);
    res.sendStatus(204);
  })
);

/**
 * Retrieves a single item.
 *
 * @param {string} itemId the ID of the item.
 * @returns {Object[]} an array containing a single item.
 */
router.get(
  '/:itemId',
  asyncWrapper(async (req, res) => {
    const { itemId } = req.params;
    const item = await retrieveItemById(itemId);
    res.json(sanitizeItems(item));
  })
);

/**
 * Updates a single item.
 *
 * @param {string} itemId the ID of the item.
 * @returns {Object[]} an array containing a single item.
 */
router.put(
  '/:itemId',
  asyncWrapper(async (req, res) => {
    const { itemId } = req.params;
    const { status } = req.body;

    if (status) {
      if (!isValidItemStatus(status)) {
        throw new Boom.Boom(
          'Cannot set item status. Please use an accepted value.',
          {
            statusCode: 400,
            acceptedValues: [validItemStatuses.values()],
          }
        );
      }
      await updateItemStatus(itemId, status);
      const item = await retrieveItemById(itemId);
      res.json(sanitizeItems(item));
    } else {
      throw new Boom.Boom('You must provide updated item information.', {
        statusCode: 400,
        acceptedKeys: ['status'],
      });
    }
  })
);

/**
 * Deletes a single item and related accounts and transactions.
 * Also removes the item from the Plaid API
 * access_token associated with the Item is no longer valid
 * https://plaid.com/docs/api/items/#itemremove
 * @param {string} itemId the ID of the item.
 * @returns status of 204 if successful
 */
router.delete(
  '/:itemId',
  asyncWrapper(async (req, res) => {
    const { itemId } = req.params;
    const { plaid_access_token: accessToken } = await retrieveItemById(itemId);
    try {
      await plaid.itemRemove({ access_token: accessToken });
    } catch (error) {
      // If the item can't be removed in Plaid, surface the error and leave the
      // local record in place rather than deleting it while the token is still live.
      console.error(
        `Error removing item ${itemId} from Plaid:`,
        error.body ?? error.message
      );
      throw new Boom.Boom('Item could not be removed in the Plaid API.', {
        statusCode: error.statusCode ?? 500,
      });
    }
    await deleteItem(itemId);

    res.sendStatus(204);
  })
);

/**
 * Retrieves all accounts associated with a single item.
 *
 * @param {string} itemId the ID of the item.
 * @returns {Object[]} an array of accounts.
 */
router.get(
  '/:itemId/accounts',
  asyncWrapper(async (req, res) => {
    const { itemId } = req.params;
    const accounts = await retrieveAccountsByItemId(itemId);
    res.json(sanitizeAccounts(accounts));
  })
);

/**
 * Retrieves all transactions associated with a single item.
 *
 * @param {string} itemId the ID of the item.
 * @returns {Object[]} an array of transactions.
 */
router.get(
  '/:itemId/transactions',
  asyncWrapper(async (req, res) => {
    const { itemId } = req.params;
    const transactions = await retrieveTransactionsByItemId(itemId);
    res.json(sanitizeTransactions(transactions));
  })
);

/**
 * Manually triggers a transactions refresh for a single item.
 *
 * @param {string} itemId the ID of the item.
 * @returns {Object} the refresh result with counts of added/modified/removed transactions.
 */
router.post(
  '/:itemId/transactions/refresh',
  asyncWrapper(async (req, res) => {
    const { itemId } = req.params;
    const { plaid_access_token: accessToken, plaid_item_id: plaidItemId } =
      await retrieveItemById(itemId);

    try {
      // Call /transactions/refresh to trigger on-demand extraction
      // This is especially important for special sandbox users like user_transactions_dynamic
      await plaid.transactionsRefresh({
        access_token: accessToken,
      });

      // /transactions/refresh is asynchronous - it triggers data extraction but doesn't wait
      // for it to complete. Plaid will fire a SYNC_UPDATES_AVAILABLE webhook when ready.
      // We'll try fetching immediately in case the data is already available (common in Sandbox),
      // but the webhook will handle the actual update when it fires.
      const result = await updateTransactions(plaidItemId);

      // Always notify that refresh was initiated
      res.json({
        refreshInitiated: true,
        addedCount: result.addedCount,
        modifiedCount: result.modifiedCount,
        removedCount: result.removedCount,
      });
    } catch (err) {
      // Return detailed error information to the frontend
      const errorResponse = {
        error: {
          message: err.body?.error_message ?? err.message,
          type: err.body?.error_type,
          code: err.body?.error_code,
          display_message: err.body?.display_message,
        },
      };
      res
        .status(err.statusCode >= 400 ? err.statusCode : 500)
        .json(errorResponse);
    }
  })
);

/**
 * -- This endpoint will only work in the sandbox enviornment --
 * Forces an Item into an ITEM_LOGIN_REQUIRED (bad) error state.
 * An ITEM_LOGIN_REQUIRED webhook will be fired after a call to this endpoint.
 * https://plaid.com/docs/api/sandbox/#sandboxitemreset_login
 *
 * @param {string} itemId the Plaid ID of the item.
 * @return {Object} the response from the Plaid API.
 */
router.post(
  '/sandbox/item/reset_login',
  asyncWrapper(async (req, res) => {
    const { itemId } = req.body;
    const { plaid_access_token: accessToken } = await retrieveItemById(itemId);
    const resetResponse = await plaid.sandboxItemResetLogin({
      access_token: accessToken,
    });
    res.json(resetResponse);
  })
);

module.exports = router;
