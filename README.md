# Mesa y Masa: Checkout.com sandbox demo

A focused demo of how a merchant on a commerce platform takes payments with Checkout.com Flow and keeps its own order system in sync with the payment result.

## What it shows

| Flow | How to run it | Result in the order system |
| --- | --- | --- |
| Approved card | Pay with 4242 4242 4242 4242 | Paid |
| Declined card | Pay with 4024 0071 8186 9214 | Not paid, with the bank's response code |
| 3D Secure challenge | Pay with 4485 5979 2948 6000, password `Checkout1!` | Paid after authentication |
| Refund | Click Refund on a Paid order | Refunded |

Any future expiry and any 3-digit CVV. Choose Spain, Portugal or France at checkout to create the order for that market. Test cards: https://www.checkout.com/docs/developer-resources/testing/test-cards

## How it works

1. **Checkout page** (`public/index.html`): the browser asks the server for a payment session, then mounts Flow with the public key. Card details go straight to Checkout.com, never to the merchant's server.
2. **Server** (`server.js`): creates payment sessions with the secret key, requests 3D Secure, and confirms every result server-side instead of trusting the browser.
3. **Order system** (`public/orders.html`, `orders.json`): stands in for Mesa y Masa's in-house order management. Orders are matched to payments by reference, and each order's status is mapped from the Checkout.com payment status. Declines carry the bank's response code, and the page summarizes acceptance and decline reasons.

## Production notes (not built here)

- **Webhooks** instead of polling: Checkout.com notifies the order system of approvals, declines, captures and refunds as they happen.
- **Duplicate protection**: each payment and refund request carries a unique ID, so if a request is retried after a timeout, the customer is never charged or refunded twice.
- **Capture timing**: capture on shipment rather than at checkout, if Mesa y Masa prefers.
- **Local payment methods** (MB WAY, Multibanco, Cartes Bancaires): enabled per market through Flow once activated on the account.

## Run it

1. Install Node.js 18 or later.
2. `npm install`
3. Copy `.env.example` to `.env` and fill in your sandbox values. Never commit `.env`.
4. `npm start`
5. Open http://localhost:3000 (checkout) and http://localhost:3000/orders.html (order system).
