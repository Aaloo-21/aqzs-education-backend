import 'dotenv/config';
import { createApp } from './app.mjs';

const PORT = Number(process.env.PORT || 4000);
const app = createApp();

app.listen(PORT, () => {
  console.log(`AQZS Education API & Publisher Portal running at http://localhost:${PORT}`);
  console.log(`  Health check : http://localhost:${PORT}/api/v1/health`);
  console.log(`  Portal UI    : http://localhost:${PORT}/`);
});
