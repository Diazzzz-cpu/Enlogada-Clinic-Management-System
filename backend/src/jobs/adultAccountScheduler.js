const env = require('../config/environment');
const logger = require('../config/logger');
const adultAccountService = require('../services/adultAccountService');
const periodic = require('./periodic');

/**
 * One adult per patient account, kept daily. [1.187.0] Marks plain owners, schedules anyone turning
 * 18 to leave the account that holds them, and takes out each record whose time has come once
 * nothing is open for them (services/adultAccountService.js). Off with ADULT_ACCOUNTS=off.
 */
module.exports = periodic({
  name: 'One adult per account',
  enabled: env.ADULT_ACCOUNTS,
  offMessage: 'One adult per account is not kept automatically (ADULT_ACCOUNTS=off).',
  everyMs: 24 * 60 * 60 * 1000,
  firstAfterMs: 3 * 60 * 1000,
  run: async () => {
    const { owners, scheduled, unlinked, waiting } = await adultAccountService.sweep();
    if (owners || scheduled || unlinked || waiting) {
      logger.info(`One adult per account: ${owners} owner(s) marked, ${scheduled} turning 18 scheduled, ${unlinked} unlinked, ${waiting} waiting on open work.`);
    }
  },
});
