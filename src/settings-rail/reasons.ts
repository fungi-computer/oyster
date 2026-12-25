/** What a key this Oyster can't store means; a provider speaks for itself. */
export const newKeyReasons = {
  custody_unavailable:
    "This instance has no credential key. Set OYSTER_CREDENTIAL_KEY and redeploy.",
  limit: "Remove a model key before adding another.",
  invalid_key: "Choose a provider, name the key and paste it.",
};

/** What a refused model choice means, in the owner's words. */
export const modelKeyReasons = {
  ...newKeyReasons,
  key_rejected: "The provider rejected this key.",
  provider_unavailable: "The provider could not be reached. Try again.",
  key_removed: "That key was removed.",
  key_source_mismatch: "That model does not belong to the key's provider.",
  model_retired: "This model was retired by its provider. Pick another model.",
  model_unavailable: "That provider has no such model.",
  invalid_model_choice: "That model choice is not valid.",
};

/** What a refused secret or credential means, in the owner's words. */
export const secretReasons = {
  not_found: "That credential was removed. Reload the page.",
  conflict: "That credential changed since you opened it. Reload the page.",
  denied: "You can't change this credential.",
  invalid_input: "Check the name, sites and value, then try again.",
  duplicate_name: "A secret with that reference already exists.",
  limit: "Revoke a secret before adding another.",
  invalid_endpoint:
    "Bind it to public https hosts only: exact names, no addresses or wildcards.",
  unsupported_subject: "That can't be given a secret.",
};

/** What a refused Discord application means, in the owner's words. */
export const discordReasons = {
  application_taken: "That Discord application is already bound.",
  not_found: "That Agent was not found.",
  invalid_input: "Check the IDs, key and bot token, then try again.",
  custody_unavailable:
    "This Oyster has no credential key, so it cannot store a bot token.",
  limit: "This Oyster holds as many sealed credentials as it can.",
};
