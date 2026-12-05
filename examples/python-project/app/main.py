from fastapi import FastAPI
from .services.orders import OrderService

app = FastAPI(title="Example Python API")


@app.get("/health")
async def health_check() -> dict[str, str]:
    """Return service health status."""
    return {"status": "ok"}


@app.get("/orders/{order_id}")
async def get_order(order_id: str, include_items: bool = False) -> dict[str, str]:
    """Fetch an order by its unique identifier."""
    service = OrderService()
    return service.find_by_id(order_id, include_items=include_items)
