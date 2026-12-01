require('dotenv').config({ quiet: true });

const listTelegramChatIds = async () => {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    console.error('Set TELEGRAM_BOT_TOKEN in the server environment first.');
    process.exitCode = 1;
    return;
  }

  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/getUpdates`, {
      signal: AbortSignal.timeout(15000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.ok) {
      throw Object.assign(new Error('Telegram chat lookup failed.'), {
        code: `TELEGRAM_HTTP_${response.status}`
      });
    }

    const chatIds = [...new Set((data.result || [])
      .map((update) => update.message?.chat?.id || update.callback_query?.message?.chat?.id)
      .filter((id) => Number.isSafeInteger(id))
      .map(String))];
    if (!chatIds.length) {
      console.log('No chat IDs found. Open your bot in Telegram and send /start, then run this command again.');
      return;
    }
    console.log(chatIds.join('\n'));
  } catch (error) {
    const code = String(error.code || 'TELEGRAM_LOOKUP_FAILED')
      .replace(/[^A-Z0-9_-]/gi, '')
      .slice(0, 80);
    console.error(`Could not retrieve chat IDs (${code}). Check the bot token and try again.`);
    process.exitCode = 1;
  }
};

listTelegramChatIds();
