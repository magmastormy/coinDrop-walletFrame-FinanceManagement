# WalletFrame-Budget

WalletFrame-Budget is a sophisticated budget management application built using modern web technologies. It streamlines personal finance tracking and savings management with an intuitive interface and powerful features.

## Key Features
- **Savings Account Management**:  
  - Render savings account cards with details like balance, automation options, and action buttons (edit, transfer, deposit, withdraw).  
  - Themed UI supporting light and dark modes.  
  - Interactive transaction tables for individual savings accounts.
- **Budget Tracking**:  
  - Easily organize and monitor income and expenditures.  
  - Set savings goals and track progress with automation options.
- **User-Friendly Actions**:  
  - Transfer funds between savings accounts.  
  - Edit savings account details.  
  - Deposit and withdraw money seamlessly.

## Technologies Used
- **Frontend**: React.js with Vite for a fast and optimized development experience.
- **Backend**: Node.js with MongoDB for efficient data management.
- **UI/UX**: Custom themes and responsive design for an enhanced user experience.

## Setup Instructions
1. **Clone the Repository**:  
   ```bash
   git clone https://github.com/magmastormy/walletFrame-Budget.git  
   cd walletFrame-Budget  
   ```
2. **Install Dependencies**:  
   ```bash
   npm install  
   ```
3. **Run the Development Server**:  
   ```bash
   npm run dev  
   ```  
   The application will be available at `http://localhost:3000`.
4. **Build for Production**:  
   ```bash
   npm run build  
   ```
5. **Test the Application**:  
   ```bash
   npm test  
   ```

## AI Providers
The AI assistant works with OpenRouter, Groq or NVIDIA (build.nvidia.com). Pick one in `.env`:
```bash
AI_PROVIDER=openrouter        # or groq, or nvidia
OPENROUTER_API_KEY=...        # GROQ_API_KEY / NVIDIA_API_KEY for the others
AI_MODEL=meta-llama/llama-3.3-70b-instruct   # optional, applies to the selected provider
```
If `AI_PROVIDER` is empty, the first provider that has a key is used. Any other provider with a key is
kept as an automatic fallback; set `AI_FALLBACK=false` to turn that off. Per-provider models can be set
with `OPENROUTER_MODEL`, `GROQ_MODEL` and `NVIDIA_MODEL`.

## Backend Tests
```bash
cd backend
npm test
```
The tests start their own in-memory MongoDB, so no database setup is needed. Set `MONGO_TEST_URI` to use a real one.

## Upgrading an Existing Database
Databases created before the latest fixes need a one-off cleanup (drops the old global category-pattern
index and removes `clerkId: null` from users). It is safe to run twice; `DRY_RUN=true` only reports.
```bash
cd backend
MONGODB_URI=<your connection string> npm run migrate:indexes
```

## Contributing
Contributions are welcome! Please follow these steps:
1. Fork the repository.
2. Create a new branch for your feature or bug fix.
3. Submit a pull request with a detailed description of your changes.

## Known Issues
- Options menu in the savings account card is not interactable.
- Error handling for savings goal deletion needs improvement.
- Write conflicts during MongoDB operations require retries or multi-document transactions.

## License
This project is licensed under the [MIT License](LICENSE).