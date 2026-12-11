// See _oracle.ts. Behind the scenes only: it reads the server's hidden pattern.

import { oracle, seedForecaster } from "./_oracle.ts";

export default await oracle(import.meta.url, { map: true, laundry: seedForecaster });
