// Deny by default: a tenant administrator must grant each capability before it takes effect.
export const ProductCapabilities = {
  productRead: "product.product.read",
  productCreate: "product.product.create",
  productChange: "product.product.change",
  customFieldConfigure: "product.custom_field.configure",
  /** Changes the views of a list that the company keeps for everybody or for a role. */
  listViewConfigure: "product.list_view.configure",
} as const
