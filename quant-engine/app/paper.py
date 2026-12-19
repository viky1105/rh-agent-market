"""Paper-trading primitives shared by the HTTP API.

Real-money mode is rejected here even if a caller asks for it. Leverage,
maintenance margin, and distance-to-liquidation are enforced for perps.
"""

from __future__ import annotations


class PaperReject(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def simulate_fill(order: dict) -> dict:
    if order.get("mode") == "live" or order.get("real_money") is True:
        raise PaperReject("REAL_MONEY_DISABLED", "Real-money execution is disabled.")
    venue = order.get("venue", "crypto_spot")
    if venue not in {"crypto_spot", "tokenized_stock", "perp"}:
        raise PaperReject("VENUE", "Unknown venue.")
    side = order["side"]
    if side not in {"buy", "sell"}:
        raise PaperReject("SIDE", "Side must be buy or sell.")
    quantity = float(order["quantity"])
    price = float(order["price"])
    if quantity <= 0 or price <= 0:
        raise PaperReject("INVALID_ORDER", "Quantity and price must be positive.")
    leverage = float(order.get("leverage") or 1)
    fee_bps = float(order.get("fee_bps", 10))
    slippage_bps = float(order.get("slippage_bps", 5))
    equity = float(order.get("equity") or 0)
    position_qty = float(order.get("position_qty") or 0)
    max_leverage = float(order.get("max_leverage") or (3 if venue == "perp" else 1))
    min_distance_bps = float(order.get("min_liquidation_distance_bps") or 400)
    maintenance = float(order.get("maintenance_margin") or 0.05)

    if venue != "perp" and leverage > 1:
        raise PaperReject("LEVERAGE", "Spot and tokenized-stock venues are unlevered.")
    if leverage > max_leverage:
        raise PaperReject("LEVERAGE", f"Leverage {leverage} exceeds the {max_leverage} cap.")
    if venue != "perp" and side == "sell" and quantity - position_qty > 1e-9:
        raise PaperReject("SHORT_DISABLED", "Spot venues cannot open a short.")

    slip = slippage_bps / 10_000
    fill = price * (1 + slip) if side == "buy" else price * (1 - slip)
    notional = quantity * fill
    fee = notional * fee_bps / 10_000
    signed = quantity if side == "buy" else -quantity
    new_qty = position_qty + signed
    increasing = abs(new_qty) > abs(position_qty) + 1e-12

    if venue == "perp" and increasing and leverage > 0:
        liq = liquidation_price(fill, leverage, side, maintenance)
        distance = abs(fill - liq) / fill * 10_000
        if distance < min_distance_bps:
            raise PaperReject(
                "LIQUIDATION_DISTANCE",
                f"Liquidation is {distance:.0f} bps away, inside the {min_distance_bps:.0f} bp floor.",
            )
        if equity > 0 and notional > equity * max_leverage + 1e-6:
            raise PaperReject("LEVERAGE", "Order notional exceeds equity times the leverage cap.")

    if venue != "perp" and side == "buy" and equity and notional + fee > equity + 1e-6:
        raise PaperReject("INSUFFICIENT_BALANCE", "Paper cash cannot cover the order.")

    return {
        "mode": "paper",
        "venue": venue,
        "side": side,
        "quantity": round(quantity, 8),
        "price": round(fill, 8),
        "reference_price": price,
        "fee": round(fee, 8),
        "notional": round(notional, 8),
        "leverage": leverage,
        "new_position_qty": round(new_qty, 8),
        "liquidation_price": round(liquidation_price(fill, max(leverage, 1), side, maintenance), 8) if venue == "perp" else None,
        "real_money": False,
    }


def liquidation_price(entry: float, leverage: float, side: str, maintenance_margin: float = 0.05) -> float:
    """Isolated-margin approximation.

    Longs liquidate below entry once the move consumes 1/leverage minus the
    maintenance buffer. Shorts liquidate above entry by the same distance.
    """
    if leverage <= 0 or entry <= 0:
        raise PaperReject("LEVERAGE", "Leverage and entry must be positive.")
    move = (1.0 / leverage) - maintenance_margin
    if side == "buy":
        return max(0.0, entry * (1.0 - move))
    return entry * (1.0 + move)


def funding_payment(quantity: float, price: float, funding_rate: float) -> float:
    """Positive means the long pays. A short (negative quantity) receives."""
    return quantity * price * funding_rate
