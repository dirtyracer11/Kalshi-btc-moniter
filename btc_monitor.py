
import time
import requests
from datetime import datetime, timezone

# Bitcoin price monitor - no real trades
URL = "https://api.coinbase.com/v2/prices/BTC-USD/spot"

previous_price = None

while True:
    try:
        response = requests.get(URL, timeout=10)
        response.raise_for_status()
        price = float(response.json()["data"]["amount"])

        now = datetime.now(timezone.utc).strftime("%H:%M:%S UTC")

        if previous_price is None:
            movement = "Starting monitor"
        elif price > previous_price:
            movement = "UP"
        elif price < previous_price:
            movement = "DOWN"
        else:
            movement = "UNCHANGED"

        print(f"{now} | BTC ${price:,.2f} | {movement}", flush=True)
        previous_price = price

    except (requests.RequestException, ValueError, KeyError) as error:
        print(f"Price check failed: {error}", flush=True)

    time.sleep(15)
