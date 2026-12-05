class BaseService:
    service_version: str = "1.0"


class OrderService(BaseService):
    """Service for managing customer orders."""

    default_currency: str = "USD"

    def find_by_id(self, order_id: str, include_items: bool = False) -> dict[str, str]:
        """Look up an order in the store."""
        return {"id": order_id, "currency": self.default_currency, "items": str(include_items)}
