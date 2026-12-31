# HAMATRIX API

Backend for the HAMATRIX gaming café system. Frontend: [hamatrix-front](https://github.com/YoussefAbbasDev/hamatrix-front).

## Features

- Authentication with sessions and roles
- Devices, sessions, products, inventory, invoices and expenses
- Reports, audit log and notifications
- Real-time updates over Socket.IO
- Database backup and restore scripts

## Tech stack

Node.js, Express, MongoDB (Mongoose), Socket.IO, JWT, Helmet, Vitest

## Getting started

```bash
git clone https://github.com/YoussefAbbasDev/hamatrix-back.git
cd hamatrix-back
npm install
cp .env.example .env   # fill in your own values
npm run dev
npm test
```
