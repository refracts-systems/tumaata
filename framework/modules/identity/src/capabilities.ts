export const IdentityCapabilities = {
  userAccountCreate: "identity.user_account.create",
  userAccountRead: "identity.user_account.read",
  /** Turns the account ids of a tenant's members into the names shown beside their work. */
  directoryRead: "identity.directory.read",
  userAccountUpdate: "identity.user_account.update",
  membershipManagerSet: "identity.membership_manager.set",
} as const
