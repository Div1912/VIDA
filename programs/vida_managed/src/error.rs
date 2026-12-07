use solana_program::program_error::ProgramError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum VidaError {
    InvalidInstructionData = 6000,
    InvalidAccountState = 6001,
    AlreadyInitialized = 6002,
    InvalidSeeds = 6003,
    UnauthorizedActor = 6004,
    AccountPaused = 6005,
    DelegationExpired = 6006,
    StalePolicyVersion = 6007,
    StaleAccountRevision = 6008,
    ReplayedAuthorization = 6009,
    AmountLimitExceeded = 6010,
    InvalidSlippageBound = 6011,
    PriceBoundViolation = 6012,
    MinOutputViolation = 6013,
    UnauthorizedCpiTarget = 6014,
    InvalidAssetMint = 6015,
    InvalidTokenAccountOwner = 6016,
    InvalidPayoutDestination = 6017,
    InvalidVenueMarketOrTrader = 6018,
    ArithmeticOverflow = 6019,
}

impl From<VidaError> for ProgramError {
    fn from(e: VidaError) -> Self {
        ProgramError::Custom(e as u32)
    }
}
