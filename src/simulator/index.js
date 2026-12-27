import { logger } from '../utils/logger.js';

const NEXT_STATUS = {
  PLACED: 'ACCEPTED',
  ACCEPTED: 'PREPARING',
  PREPARING: 'OUT_FOR_DELIVERY',
  OUT_FOR_DELIVERY: 'DELIVERED',
};

export function createOrderSimulator(db, commerceService, { stepSeconds = 20 } = {}) {
  let timer = null;

  function tick() {
    const activeOrders = db
      .prepare(
        "SELECT id, status FROM orders WHERE status IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY')"
      )
      .all();

    let advanced = 0;
    for (const order of activeOrders) {
      const next = NEXT_STATUS[order.status];
      if (!next) continue;
      try {
        commerceService.transitionOrderStatus(order.id, next, { actor: 'simulator' });
        advanced += 1;
      } catch (err) {
        logger.error(`Simulator failed advancing order ${order.id}`, err);
      }
    }
    if (advanced > 0) {
      logger.info(`Simulator advanced ${advanced} order(s)`);
    }
    return advanced;
  }

  function start() {
    if (timer) return;
    const intervalMs = Math.max(1, Number(stepSeconds || 20)) * 1000;
    timer = setInterval(() => {
      try {
        tick();
      } catch (err) {
        logger.error('Simulator tick error', err);
      }
    }, intervalMs);
    if (timer.unref) timer.unref();
    logger.info(`Order simulator started (step=${stepSeconds}s)`);
  }

  function stop() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
    logger.info('Order simulator stopped');
  }

  return { tick, start, stop };
}
