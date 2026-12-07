use solana_program::pubkey;
use solana_program::pubkey::Pubkey;

pub const SPL_TOKEN_PROGRAM_ID: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const JUPITER_V6_PROGRAM_ID: Pubkey = pubkey!("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
pub const PHOENIX_ETERNAL_PROGRAM_ID: Pubkey =
    pubkey!("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih");
pub const EMBER_PROGRAM_ID: Pubkey = pubkey!("EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy");

pub const PERP_ASSET_MAP_DISCRIMINATOR: [u8; 8] = [0x8e, 0x36, 0x73, 0xdf, 0x7c, 0xef, 0x6c, 0x26];
pub const TRADER_DISCRIMINATOR: [u8; 8] = [0x3b, 0xc3, 0x9b, 0xc9, 0x9f, 0x72, 0xb1, 0xd8];

// Anchor discriminants verified against @ellipsis-labs/rise
pub const EMBER_DISC_DEPOSIT: [u8; 8] = [242, 35, 198, 137, 82, 225, 242, 182];
pub const EMBER_DISC_WITHDRAW: [u8; 8] = [183, 18, 70, 156, 148, 109, 161, 34];
pub const PHOENIX_DISC_DEPOSIT_FUNDS: [u8; 8] = [202, 39, 52, 211, 53, 20, 250, 88];
pub const PHOENIX_DISC_WITHDRAW_FUNDS: [u8; 8] = [241, 36, 29, 111, 208, 31, 104, 217];
pub const PHOENIX_DISC_PLACE_MARKET_ORDER: [u8; 8] = [90, 118, 192, 252, 192, 99, 39, 145];
