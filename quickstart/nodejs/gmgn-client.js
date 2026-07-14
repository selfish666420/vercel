const axios = require('axios');
const crypto = require('crypto');

class GMGNClient {
  constructor(apiKey, apiSecret, baseURL = 'https://api.gmgn.ai') {
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
    this.baseURL = baseURL;
    this.client = axios.create({ baseURL });
  }

  // Sign message with HMAC-SHA256
  sign(message) {
    try {
      const hmac = crypto.createHmac('sha256', this.apiSecret);
      hmac.update(message);
      return hmac.digest('hex');
    } catch (e) {
      console.error('HMAC signing failed', e?.message || e);
      return null;
    }
  }

  // Create signed request
  async makeRequest(method, endpoint, data = null) {
    try {
      const timestamp = Date.now().toString();
      const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
      
      // Create message to sign: timestamp + method + path + body
      let messageStr = `${timestamp}${method.toUpperCase()}${path}`;
      if (data) {
        messageStr += JSON.stringify(data);
      }

      const signature = this.sign(messageStr);
      if (!signature) throw new Error('Signing failed');

      const headers = {
        'X-API-Key': this.apiKey,
        'X-Signature': signature,
        'X-Timestamp': timestamp,
        'Content-Type': 'application/json'
      };

      const config = {
        method: method.toUpperCase(),
        url: endpoint,
        headers,
        data
      };

      const response = await this.client(config);
      return response.data;
    } catch (e) {
      console.error(`GMGN API error (${method} ${endpoint}):`, e?.message || e);
      throw e;
    }
  }

  // Get token info
  async getTokenInfo(chain, tokenAddress) {
    return this.makeRequest('GET', `/tokens/${chain}/${tokenAddress}`);
  }

  // Get account balance
  async getBalance() {
    return this.makeRequest('GET', '/account/balance');
  }

  // Place market order
  async placeMarketOrder(chain, tokenAddress, side, amount) {
    const data = {
      chain,
      tokenAddress,
      side, // 'buy' or 'sell'
      amount,
      orderType: 'market'
    };
    return this.makeRequest('POST', '/orders', data);
  }

  // Get order status
  async getOrderStatus(orderId) {
    return this.makeRequest('GET', `/orders/${orderId}`);
  }

  // Cancel order
  async cancelOrder(orderId) {
    return this.makeRequest('DELETE', `/orders/${orderId}`);
  }
}

module.exports = GMGNClient;
