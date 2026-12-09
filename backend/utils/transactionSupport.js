const mongoose = require('mongoose');

// Multi-document transactions only work on replica sets / sharded clusters, not standalone mongod.
// startTransaction() on a standalone only fails on the first query, so detect it up front instead.
const TRANSACTION_TOPOLOGIES = ['ReplicaSetWithPrimary', 'Sharded', 'LoadBalanced'];

const supportsTransactions = () => {
    if (process.env.MONGODB_REPLICA_SET === 'false') {
        return false;
    }
    try {
        const topologyType = mongoose.connection.getClient()?.topology?.description?.type;
        return TRANSACTION_TOPOLOGIES.includes(topologyType);
    } catch (error) {
        return false;
    }
};

/**
 * Start a session with an open transaction, or return null when transactions aren't supported
 * @returns {Promise<mongoose.ClientSession|null>}
 */
const startTransactionSession = async () => {
    if (!supportsTransactions()) {
        return null;
    }
    const session = await mongoose.startSession();
    session.startTransaction();
    return session;
};

module.exports = {
    supportsTransactions,
    startTransactionSession
};
