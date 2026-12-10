/**
 * Clerk Authentication Middleware
 * Handles user authentication using Clerk's session tokens
 * Falls back to JWT for API-only authentication
 * 
 * Normalizes Clerk's auth data to match the existing req.user / req.authUserId pattern
 * so all controllers continue to work without modification.
 */
const { requireAuth, clerkClient } = require('@clerk/express');
const logger = require('../utils/logger');
const User = require('../models/User');

const hasClerkConfig = () => {
    return process.env.CLERK_SECRET_KEY;
};

/**
 * Create the local user for a Clerk account on first sign-in
 * Handles concurrent first requests (the app fires several at once) and email/username collisions
 * @param {string} clerkUserId - Clerk user ID
 * @returns {Promise<Object>} The local user document
 */
const createUserFromClerk = async (clerkUserId) => {
    const clerkUser = await clerkClient.users.getUser(clerkUserId);

    const primaryEmail = clerkUser?.emailAddresses?.find(e => e.id === clerkUser.primaryEmailAddressId) || clerkUser?.emailAddresses?.[0];
    const email = (primaryEmail?.emailAddress || '').toLowerCase();
    const firstName = clerkUser?.firstName || 'Clerk';
    const lastName = clerkUser?.lastName || 'User';
    const username = clerkUser?.username || email.split('@')[0] || `user_${clerkUserId.slice(0, 8)}`;

    const buildUser = (name) => new User({
        clerkId: clerkUserId,
        email,
        firstName,
        lastName,
        username: name,
        isActive: true,
        tokens: []
    });

    try {
        const user = buildUser(username);
        await user.save();
        logger.info('Created new user from Clerk session', { clerkUserId, email });
        return user;
    } catch (saveError) {
        if (saveError.code !== 11000) {
            throw saveError;
        }

        // Another request created this user first
        const existingUser = await User.findOne({ clerkId: clerkUserId });
        if (existingUser) {
            return existingUser;
        }

        // A password account with the same email: link it, but only when Clerk verified the address
        if (email && primaryEmail?.verification?.status === 'verified') {
            const linkedUser = await User.findOneAndUpdate(
                { email, clerkId: null },
                { $set: { clerkId: clerkUserId } },
                { new: true }
            );
            if (linkedUser) {
                logger.info('Linked Clerk session to existing user', { clerkUserId, email });
                return linkedUser;
            }
        }

        // The email belongs to another account that Clerk has not verified, so never merge them
        if (email && await User.exists({ email })) {
            const conflictError = new Error('An account with this email already exists');
            conflictError.statusCode = 409;
            throw conflictError;
        }

        // Username already taken by someone else
        const user = buildUser(`${username}_${clerkUserId.slice(-6)}`);
        await user.save();
        return user;
    }
};

const clerkAuthMiddleware = async (req, res, next) => {
    if (!hasClerkConfig()) {
        return next();
    }

    const clerkMiddleware = requireAuth({
        authorizedParties: process.env.CLERK_AUTHORIZED_PARTIES?.split(',')?.map(p => p.trim()).filter(Boolean),
    });

    try {
        await clerkMiddleware(req, res, async (clerkError) => {
            // Errors thrown in this callback are not caught by the outer try/catch
            try {
                if (clerkError) {
                    return next(clerkError);
                }

                if (req.auth && req.auth.userId) {
                    const clerkUserId = req.auth.userId;

                    let user = await User.findOne({ clerkId: clerkUserId });

                    if (!user) {
                        try {
                            user = await createUserFromClerk(clerkUserId);
                        } catch (fetchError) {
                            logger.error('Failed to create user from Clerk session', { error: fetchError.message });
                            return res.status(fetchError.statusCode || 500).json({
                                error: fetchError.statusCode === 409 ? fetchError.message : 'Failed to create user account'
                            });
                        }
                    }

                    req.user = user.toObject ? user.toObject() : user;
                    delete req.user.password;
                    req.authUserId = user._id.toString();
                    req.tokenJti = req.auth.sessionId;
                }
                next();
            } catch (error) {
                logger.error('Clerk user lookup failed', { error: error.message });
                next(error);
            }
        });
    } catch (error) {
        logger.warn('Clerk authentication failed', { error: error.message });
        next(error);
    }
};

module.exports = {
    clerkAuthMiddleware,
    hasClerkConfig
};
