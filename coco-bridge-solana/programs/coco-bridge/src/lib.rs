use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};
use anchor_lang::solana_program::hash::hash;

declare_id!("C3ix6WonfZrv9jLViUifEk8MMEzoVbPYeyhsCp72dQN4");

#[program]
pub mod coco_bridge {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        let config = &mut ctx.accounts.config;
        config.admin = ctx.accounts.admin.key();
        config.relayer_count = 1;
        config.relayers[0] = ctx.accounts.admin.key();
        config.threshold = 1;
        config.paused = false;
        emit!(ConfigInitialized { admin: config.admin });
        Ok(())
    }

    pub fn add_relayer(ctx: Context<ManageRelayer>, relayer: Pubkey) -> Result<()> {
        let config = &mut ctx.accounts.config;
        require!(ctx.accounts.admin.key() == config.admin, BridgeError::NotAdmin);
        let count = config.relayer_count;
        require!(
            count < MAX_RELAYERS,
            BridgeError::TooManyRelayers
        );
        for i in 0..count as usize {
            require!(config.relayers[i] != relayer, BridgeError::AlreadyRelayer);
        }
        config.relayers[count as usize] = relayer;
        config.relayer_count = count + 1;
        emit!(RelayerAdded { relayer });
        Ok(())
    }

    pub fn remove_relayer(ctx: Context<ManageRelayer>, relayer: Pubkey) -> Result<()> {
        let config = &mut ctx.accounts.config;
        require!(ctx.accounts.admin.key() == config.admin, BridgeError::NotAdmin);
        let count = config.relayer_count;
        let mut found = false;
        for i in 0..count as usize {
            if config.relayers[i] == relayer {
                config.relayers[i] = config.relayers[count as usize - 1];
                config.relayer_count = count - 1;
                require!(config.threshold <= config.relayer_count, BridgeError::ThresholdTooHigh);
                found = true;
                break;
            }
        }
        require!(found, BridgeError::RelayerNotFound);
        emit!(RelayerRemoved { relayer });
        Ok(())
    }

    pub fn set_paused(ctx: Context<ManageRelayer>, paused: bool) -> Result<()> {
        let config = &mut ctx.accounts.config;
        require!(ctx.accounts.admin.key() == config.admin, BridgeError::NotAdmin);
        config.paused = paused;
        emit!(BridgePaused { paused });
        Ok(())
    }

    pub fn set_threshold(ctx: Context<ManageRelayer>, threshold: u8) -> Result<()> {
        let config = &mut ctx.accounts.config;
        require!(ctx.accounts.admin.key() == config.admin, BridgeError::NotAdmin);
        require!(threshold > 0, BridgeError::InvalidThreshold);
        require!(threshold <= config.relayer_count, BridgeError::InvalidThreshold);
        config.threshold = threshold;
        emit!(ThresholdChanged { threshold });
        Ok(())
    }

    pub fn lock_tokens(
        ctx: Context<LockTokens>,
        amount: u64,
        coco_address: [u8; 32],
    ) -> Result<()> {
        let config = &ctx.accounts.config;
        require!(!config.paused, BridgeError::BridgePaused);

        let vault_ata = &ctx.accounts.vault_ata;
        let user_ata = &ctx.accounts.user_ata;
        let token_program = &ctx.accounts.token_program;
        let authority = &ctx.accounts.user;

        let cpi_accounts = Transfer {
            from: user_ata.to_account_info(),
            to: vault_ata.to_account_info(),
            authority: authority.to_account_info(),
        };
        let cpi_ctx = CpiContext::new(token_program.to_account_info(), cpi_accounts);
        token::transfer(cpi_ctx, amount)?;

        let clock = Clock::get()?;
        let mut preimage = Vec::new();
        preimage.extend_from_slice(&clock.unix_timestamp.to_le_bytes());
        preimage.extend_from_slice(&authority.key().to_bytes());
        preimage.extend_from_slice(&amount.to_le_bytes());
        preimage.extend_from_slice(&coco_address);
        let source_tx_hash = hash(&preimage).to_bytes();

        emit!(TokensLocked {
            user: authority.key(),
            amount,
            coco_address,
            source_tx_hash,
        });
        Ok(())
    }

    pub fn unlock_tokens(
        ctx: Context<UnlockTokens>,
        withdrawal_id: u64,
        amount: u64,
    ) -> Result<()> {
        let config = &ctx.accounts.config;
        require!(!config.paused, BridgeError::BridgePaused);

        // M-of-N is enforced by requiring N unique relayer signers: the named
        // `relayer` plus any additional signer accounts in `remaining_accounts`.
        let mut signers: Vec<Pubkey> = Vec::new();
        let mut add_signer = |key: Pubkey| -> Result<()> {
            require!(
                config.relayers[..config.relayer_count as usize].contains(&key),
                BridgeError::NotRelayer
            );
            require!(!signers.contains(&key), BridgeError::DuplicateRelayer);
            signers.push(key);
            Ok(())
        };
        add_signer(ctx.accounts.relayer.key())?;
        for account in ctx.remaining_accounts.iter() {
            require!(account.is_signer, BridgeError::NotRelayer);
            add_signer(*account.key)?;
        }
        drop(add_signer);
        require!(
            signers.len() as u8 >= config.threshold,
            BridgeError::ThresholdNotMet
        );

        let vault_ata = &ctx.accounts.vault_ata;
        let dest_ata = &ctx.accounts.dest_ata;
        let token_program = &ctx.accounts.token_program;
        let vault_authority = &ctx.accounts.vault_authority;

        let seeds = &[
            b"vault".as_ref(),
            &ctx.accounts.mint.key().to_bytes(),
            &[ctx.bumps.vault_authority],
        ];
        let signer_seeds = &[&seeds[..]];

        let cpi_accounts = Transfer {
            from: vault_ata.to_account_info(),
            to: dest_ata.to_account_info(),
            authority: vault_authority.to_account_info(),
        };
        let cpi_ctx = CpiContext::new_with_signer(
            token_program.to_account_info(),
            cpi_accounts,
            signer_seeds,
        );
        token::transfer(cpi_ctx, amount)?;

        let clock = Clock::get()?;
        let mut preimage = Vec::new();
        preimage.extend_from_slice(&clock.unix_timestamp.to_le_bytes());
        preimage.extend_from_slice(&withdrawal_id.to_le_bytes());
        preimage.extend_from_slice(&dest_ata.key().to_bytes());
        preimage.extend_from_slice(&amount.to_le_bytes());
        let source_tx_hash = hash(&preimage).to_bytes();

        emit!(TokensUnlocked {
            withdrawal_id,
            user: ctx.accounts.dest_ata.owner,
            amount,
            source_tx_hash,
        });
        Ok(())
    }
}

// ═════════════════════════════════════════════════════════════════════
// ACCOUNTS
// ═════════════════════════════════════════════════════════════════════

const MAX_RELAYERS: u8 = 10;

#[account]
pub struct BridgeConfig {
    pub admin: Pubkey,
    pub relayers: [Pubkey; 10],
    pub relayer_count: u8,
    pub threshold: u8,
    pub paused: bool,
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(init, seeds = [b"config"], bump, payer = admin, space = 8 + 32 + 32*10 + 1 + 1 + 1)]
    pub config: Account<'info, BridgeConfig>,
    #[account(mut)]
    pub admin: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ManageRelayer<'info> {
    #[account(mut, seeds = [b"config"], bump)]
    pub config: Account<'info, BridgeConfig>,
    #[account()]
    pub admin: Signer<'info>,
}

#[derive(Accounts)]
pub struct LockTokens<'info> {
    #[account(seeds = [b"config"], bump)]
    pub config: Account<'info, BridgeConfig>,
    pub mint: Account<'info, Mint>,
    #[account(
        mut,
        token::mint = mint,
        token::authority = vault_authority,
    )]
    pub vault_ata: Account<'info, TokenAccount>,
    #[account(
        mut,
        token::mint = mint,
        constraint = user_ata.owner == user.key(),
    )]
    pub user_ata: Account<'info, TokenAccount>,
    pub user: Signer<'info>,
    /// CHECK: PDA seeds verified
    #[account(seeds = [b"vault", mint.key().as_ref()], bump)]
    pub vault_authority: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

#[account]
pub struct ProcessedWithdrawal {
    pub bump: u8,
}

#[derive(Accounts)]
#[instruction(withdrawal_id: u64)]
pub struct UnlockTokens<'info> {
    #[account(seeds = [b"config"], bump)]
    pub config: Account<'info, BridgeConfig>,
    pub mint: Account<'info, Mint>,
    #[account(
        mut,
        token::mint = mint,
        token::authority = vault_authority,
    )]
    pub vault_ata: Account<'info, TokenAccount>,
    #[account(
        mut,
        token::mint = mint,
    )]
    pub dest_ata: Account<'info, TokenAccount>,
    /// CHECK: PDA seeds verified
    #[account(seeds = [b"vault", mint.key().as_ref()], bump)]
    pub vault_authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub relayer: Signer<'info>,
    #[account(
        init,
        payer = relayer,
        seeds = [b"processed", withdrawal_id.to_le_bytes().as_ref()],
        bump,
        space = 8 + 1
    )]
    pub processed: Account<'info, ProcessedWithdrawal>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

// ═════════════════════════════════════════════════════════════════════
// EVENTS
// ═════════════════════════════════════════════════════════════════════

#[event]
pub struct ConfigInitialized {
    pub admin: Pubkey,
}

#[event]
pub struct RelayerAdded {
    pub relayer: Pubkey,
}

#[event]
pub struct RelayerRemoved {
    pub relayer: Pubkey,
}

#[event]
pub struct BridgePaused {
    pub paused: bool,
}

#[event]
pub struct ThresholdChanged {
    pub threshold: u8,
}

#[event]
pub struct TokensLocked {
    pub user: Pubkey,
    pub amount: u64,
    pub coco_address: [u8; 32],
    pub source_tx_hash: [u8; 32],
}

#[event]
pub struct TokensUnlocked {
    pub withdrawal_id: u64,
    pub user: Pubkey,
    pub amount: u64,
    pub source_tx_hash: [u8; 32],
}

// ═════════════════════════════════════════════════════════════════════
// ERRORS
// ═════════════════════════════════════════════════════════════════════

#[error_code]
pub enum BridgeError {
    #[msg("Not the admin")]
    NotAdmin,
    #[msg("Not an authorized relayer")]
    NotRelayer,
    #[msg("Bridge is paused")]
    BridgePaused,
    #[msg("Too many relayers")]
    TooManyRelayers,
    #[msg("Account is already a relayer")]
    AlreadyRelayer,
    #[msg("Relayer not found")]
    RelayerNotFound,
    #[msg("Invalid threshold")]
    InvalidThreshold,
    #[msg("Threshold is higher than the relayer count")]
    ThresholdTooHigh,
    #[msg("Threshold not met")]
    ThresholdNotMet,
    #[msg("Duplicate relayer")]
    DuplicateRelayer,
}
