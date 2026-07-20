use alkanes_runtime::auth::AuthenticatedResponder;
use alkanes_runtime::declare_alkane;
use alkanes_runtime::message::MessageDispatch;
#[allow(unused_imports)]
use alkanes_runtime::{
    println,
    stdio::{stdout, Write},
};
use alkanes_runtime::{runtime::AlkaneResponder, storage::StoragePointer, token::Token};
use alkanes_support::response::CallResponse;
use anyhow::{anyhow, Result};
use metashrew_support::compat::{to_arraybuffer_layout, to_passback_ptr};
use metashrew_support::index_pointer::KeyValuePointer;
use alkanes_support::utils::overflow_error;
use alkanes_support::id::AlkaneId;
use alkanes_support::parcel::AlkaneTransferParcel;
use alkanes_support::cellpack::Cellpack;
use std::sync::Arc;
use alkanes_runtime::imports::__call;

/// Orbital template ID - this is the template used for creating orbital instances
pub const ORBITAL_TEMPLATE_ID: u128 = 0xe0e2;

/// Collection alkane that acts as a factory for orbital instances
#[derive(Default)]
pub struct Collection(());

/// TokenName struct to hold two u128 values for the name
#[derive(Default, Clone, Copy)]
pub struct TokenName {
    pub part1: u128,
    pub part2: u128,
}

impl From<TokenName> for String {
    fn from(name: TokenName) -> Self {
        // Trim both parts and concatenate them
        format!("{}{}", trim(name.part1), trim(name.part2))
    }
}

impl TokenName {
    pub fn new(part1: u128, part2: u128) -> Self {
        Self { part1, part2 }
    }
}

/// Trims a u128 value to a String by removing trailing zeros
pub fn trim(v: u128) -> String {
    String::from_utf8(
        v.to_le_bytes()
            .into_iter()
            .fold(Vec::<u8>::new(), |mut r, v| {
                if v != 0 {
                    r.push(v)
                }
                r
            }),
    )
    .unwrap_or_default()
}

/// Message enum for opcode-based dispatch
#[derive(MessageDispatch)]
enum CollectionMessage {
    /// Initialize the collection
    #[opcode(0)]
    Initialize {
        /// Name part 1
        name_part1: u128,
        /// Name part 2
        name_part2: u128,
        /// Symbol
        symbol: u128,
    },

    /// Create a new orbital instance (only callable by the authorized minter)
    #[opcode(77)]
    CreateOrbital,

    /// Set the authorized minter (sale contract). Requires the collection's
    /// auth token (minted to the deployer at initialize) in incoming alkanes.
    #[opcode(78)]
    SetAuthorizedMinter {
        /// Minter alkane block
        block: u128,
        /// Minter alkane tx
        tx: u128,
    },

    /// Get the name of the collection
    #[opcode(99)]
    #[returns(String)]
    GetName,

    /// Get the symbol of the collection
    #[opcode(100)]
    #[returns(String)]
    GetSymbol,

    /// Get the total supply of the collection
    #[opcode(101)]
    #[returns(u128)]
    GetTotalSupply,

    /// Get the count of orbitals that have been minted
    #[opcode(102)]
    #[returns(u128)]
    GetOrbitalCount,

    /// Get the data of the collection with optional transform
    #[opcode(1000)]
    #[returns(Vec<u8>)]
    GetData,
}

impl Token for Collection {
    fn name(&self) -> String {
        let name_pointer = StoragePointer::from_keyword("/name");
        let name_bytes = name_pointer.get();
        if name_bytes.len() == 0 {
            return String::from("Orbital Collection");
        }
        
        String::from_utf8_lossy(name_bytes.as_ref()).to_string()
    }

    fn symbol(&self) -> String {
        let symbol_pointer = StoragePointer::from_keyword("/symbol");
        let symbol_bytes = symbol_pointer.get();
        if symbol_bytes.len() == 0 {
            return String::from("Collection");
        }
        
        String::from_utf8_lossy(symbol_bytes.as_ref()).to_string()
    }
}

impl Collection {
    /// Get the pointer to the name
    pub fn name_pointer(&self) -> StoragePointer {
        StoragePointer::from_keyword("/name")
    }

    /// Set the name
    pub fn set_name(&self, name: &str) {
        self.name_pointer().set(Arc::new(name.as_bytes().to_vec()));
    }

    /// Get the pointer to the symbol
    pub fn symbol_pointer(&self) -> StoragePointer {
        StoragePointer::from_keyword("/symbol")
    }

    /// Set the symbol
    pub fn set_symbol(&self, symbol: &str) {
        self.symbol_pointer().set(Arc::new(symbol.as_bytes().to_vec()));
    }

    /// Set the name and symbol
    pub fn set_name_and_symbol(&self, name: TokenName, symbol: u128) {
        let name_string: String = name.into();
        self.set_name(&name_string);
        self.set_string_field(self.symbol_pointer(), symbol);
    }

    /// Set a string field in storage
    fn set_string_field(&self, mut pointer: StoragePointer, v: u128) {
        pointer.set(Arc::new(trim(v).as_bytes().to_vec()));
    }

    /// Get the total supply
    pub fn total_supply(&self) -> u128 {
        // Collection itself doesn't have units, so always return 0
        0
    }

    /// Get the fuel amount for calls
    pub fn fuel(&self) -> u64 {
        // Default fuel value
        1000000
    }

    /// Get the orbital template ID
    pub fn orbital_template(&self) -> u128 {
        // Return the constant template ID
        ORBITAL_TEMPLATE_ID
    }

    /// Get the pointer to the container sequence
    pub fn container_sequence_pointer(&self) -> StoragePointer {
        StoragePointer::from_keyword("/container-sequence")
    }

    /// Get the container sequence
    pub fn container_sequence(&self) -> u128 {
        self.container_sequence_pointer().get_value::<u128>()
    }

    /// Set the container sequence
    pub fn set_container_sequence(&self, sequence: u128) {
        self.container_sequence_pointer().set_value::<u128>(sequence);
    }

    /// Get the pointer to the instances registry
    pub fn instances_pointer(&self) -> StoragePointer {
        StoragePointer::from_keyword("/instances")
    }

    /// Get the number of instances
    pub fn instances_count(&self) -> u128 {
        self.instances_pointer().get_value::<u128>()
    }

    /// Set the number of instances
    pub fn set_instances_count(&self, count: u128) {
        self.instances_pointer().set_value::<u128>(count);
    }

    /// Add an instance to the registry
    pub fn add_instance(&self, instance_id: &AlkaneId) -> Result<u128> {
        let count = self.instances_count();
        let new_count = overflow_error(count.checked_add(1))
            .map_err(|_| anyhow!("instances count overflow"))?;
        
        // Serialize the AlkaneId to bytes
        let mut bytes = Vec::with_capacity(32);
        bytes.extend_from_slice(&instance_id.block.to_le_bytes());
        bytes.extend_from_slice(&instance_id.tx.to_le_bytes());
        // Store the instance ID with its sequence number
        let bytes_vec = new_count.to_le_bytes().to_vec();
        let mut instance_pointer = self.instances_pointer().select(&bytes_vec);
        instance_pointer.set(Arc::new(bytes));
        
        // Update the count
        self.set_instances_count(new_count);
        
        Ok(new_count)
    }

    /// Get an instance by sequence number
    pub fn get_instance(&self, sequence: u128) -> Option<AlkaneId> {
        let bytes_vec = sequence.to_le_bytes().to_vec();
        let instance_pointer = self.instances_pointer().select(&bytes_vec);
        let instance = instance_pointer.get();
        if instance.len() > 0 {
            let bytes = instance.as_ref();
            Some(AlkaneId {
                block: u128::from_le_bytes(bytes[0..16].try_into().unwrap()),
                tx: u128::from_le_bytes(bytes[16..32].try_into().unwrap()),
            })
        } else {
            None
        }
    }

    /// Get the pointer to the authorized minter
    pub fn authorized_minter_pointer(&self) -> StoragePointer {
        StoragePointer::from_keyword("/authorized-minter")
    }

    /// Get the authorized minter, if one has been set
    pub fn authorized_minter(&self) -> Option<AlkaneId> {
        let data = self.authorized_minter_pointer().get();
        if data.len() < 32 {
            return None;
        }
        let bytes = data.as_ref();
        Some(AlkaneId {
            block: u128::from_le_bytes(bytes[0..16].try_into().unwrap()),
            tx: u128::from_le_bytes(bytes[16..32].try_into().unwrap()),
        })
    }

    /// Store the authorized minter
    pub fn store_authorized_minter(&self, id: &AlkaneId) {
        let mut bytes = Vec::with_capacity(32);
        bytes.extend_from_slice(&id.block.to_le_bytes());
        bytes.extend_from_slice(&id.tx.to_le_bytes());
        self.authorized_minter_pointer().set(Arc::new(bytes));
    }

    /// Check if an alkane ID is authorized to create orbitals.
    /// Until a minter is set via SetAuthorizedMinter (opcode 78, auth-token
    /// gated), NOBODY can mint — a paid launch must never have an open
    /// free-mint window between deploy and gate configuration.
    pub fn is_authorized(&self, alkane_id: &AlkaneId) -> bool {
        match self.authorized_minter() {
            Some(minter) => *alkane_id == minter,
            None => false,
        }
    }


    /// Observe initialization to prevent multiple initializations
    pub fn observe_initialization(&self) -> Result<()> {
        let mut pointer = StoragePointer::from_keyword("/initialized");
        if pointer.get().len() == 0 {
            pointer.set_value::<u8>(0x01);
            Ok(())
        } else {
            Err(anyhow!("already initialized"))
        }
    }

    /// Initialize the collection
    fn initialize(&self, name_part1: u128, name_part2: u128, symbol: u128) -> Result<CallResponse> {
        let context = self.context()?;
        let mut response = CallResponse::forward(&context.incoming_alkanes);

        // Prevent multiple initializations
        self.observe_initialization()?;

        // Create TokenName from the two parts
        let name = TokenName::new(name_part1, name_part2);
        self.set_name_and_symbol(name, symbol);

        // Initialize the instances count
        self.set_instances_count(0);

        // Mint the collection's auth token (1 unit) to the deployer — it
        // gates SetAuthorizedMinter. NOTE: this consumes a sequence number,
        // so it must run before the container_sequence read below.
        response.alkanes.0.push(self.deploy_auth_token(1)?);

        // The container is deployed by the [1, 0] call below and will receive
        // the NEXT sequence number — read it from the host BEFORE the call
        // (the previous `myself.tx + 1` guess only held when the collection
        // itself was the last allocation in the tx).
        let container_sequence = self.sequence();

        // Deploy the container using [1, 0] cellpack target with [0] opcode.
        // The runtime locates the container wasm in this tx's witness
        // envelope and deploys it as part of the call.
        let container_cellpack = Cellpack {
            target: AlkaneId {
                block: 1,
                tx: 0,
            },
            inputs: vec![0],
        };

        self.call(
            &container_cellpack,
            &AlkaneTransferParcel::default(),
            self.fuel()
        )?;

        // Store the container sequence number
        self.set_container_sequence(container_sequence);

        Ok(response)
    }

    /// Create a new orbital instance
    fn create_orbital(&self) -> Result<CallResponse> {
        let context = self.context()?;
        let mut response = CallResponse::forward(&context.incoming_alkanes);

        // Check if the caller is authorized
        if !self.is_authorized(&context.caller) {
            return Err(anyhow!("Unauthorized caller"));
        }

        // The spawned orbital will receive the NEXT sequence number — read it
        // from the host BEFORE the factory call (the previous code recorded
        // `myself.tx`, i.e. the collection's OWN id, for every instance).
        let sequence = self.sequence();

        // Get the next index (0-based)
        let index = self.instances_count();

        // Factory up the orbital using [6, self.orbital_template()] cellpack
        let orbital_cellpack = Cellpack {
            target: AlkaneId {
                block: 6,
                tx: self.orbital_template(),
            },
            inputs: vec![0, index], // Initialize opcode with index
        };

        // The orbital's initialize mints its single unit and returns it; the
        // runtime credits that unit to us (the caller). It MUST be forwarded
        // in our own response below or it stays escrowed in the collection
        // forever (retention semantics).
        let orbital_call_response = self.call(
            &orbital_cellpack,
            &AlkaneTransferParcel::default(),
            self.fuel()
        )?;

        let instance_id = AlkaneId {
            block: 2,
            tx: sequence,
        };

        // Add the instance to the registry
        self.add_instance(&instance_id)?;

        // Forward the freshly minted orbital unit to our caller (sale/buyer).
        for transfer in orbital_call_response.alkanes.0.iter() {
            response.alkanes.0.push(transfer.clone());
        }

        // Serialize the instance ID and index
        let mut bytes = Vec::with_capacity(48);
        bytes.extend_from_slice(&instance_id.block.to_le_bytes());
        bytes.extend_from_slice(&instance_id.tx.to_le_bytes());
        bytes.extend_from_slice(&index.to_le_bytes()); // Add the index (0-based)
        
        response.data = bytes;

        Ok(response)
    }

    /// Set the authorized minter (auth-token gated)
    fn set_authorized_minter(&self, block: u128, tx: u128) -> Result<CallResponse> {
        let context = self.context()?;
        // forward() returns the auth token to its owner after the check
        let response = CallResponse::forward(&context.incoming_alkanes);

        self.only_owner()?;
        self.store_authorized_minter(&AlkaneId { block, tx });

        Ok(response)
    }

    /// Get the name of the collection
    fn get_name(&self) -> Result<CallResponse> {
        let context = self.context()?;
        let mut response = CallResponse::forward(&context.incoming_alkanes);

        response.data = self.name().into_bytes();

        Ok(response)
    }

    /// Get the symbol of the collection
    fn get_symbol(&self) -> Result<CallResponse> {
        let context = self.context()?;
        let mut response = CallResponse::forward(&context.incoming_alkanes);

        response.data = self.symbol().into_bytes();

        Ok(response)
    }

    /// Get the total supply of the collection
    fn get_total_supply(&self) -> Result<CallResponse> {
        let context = self.context()?;
        let mut response = CallResponse::forward(&context.incoming_alkanes);

        // Collection itself doesn't have units, so always return 0
        response.data = 0u128.to_le_bytes().to_vec();

        Ok(response)
    }

    /// Get the count of orbitals that have been minted
    fn get_orbital_count(&self) -> Result<CallResponse> {
        let context = self.context()?;
        let mut response = CallResponse::forward(&context.incoming_alkanes);

        response.data = self.instances_count().to_le_bytes().to_vec();

        Ok(response)
    }

    /// Get the data of the collection
    fn get_data(&self) -> Result<CallResponse> {
        let context = self.context()?;
        let mut response = CallResponse::forward(&context.incoming_alkanes);

        // Create a cellpack to call the container's GetData opcode
        // The container is at AlkaneId { block: 2, tx: self.container_sequence() }
        let container_id = AlkaneId {
            block: 2,
            tx: self.container_sequence(),
        };
        
        let cellpack = Cellpack {
            target: container_id,
            inputs: vec![1000], // GetData opcode
        };
        
        // Call the container's GetData opcode
        let call_response = self.staticcall(
            &cellpack,
            &AlkaneTransferParcel::default(),
            <Self as AlkaneResponder>::fuel(&self)
        )?;
        
        // Pass the bytes with NO transform to the caller
        response.data = call_response.data;

        Ok(response)
    }
}

impl AlkaneResponder for Collection {}
impl AuthenticatedResponder for Collection {}

// Use the declare_alkane macro
declare_alkane! {
    impl AlkaneResponder for Collection {
        type Message = CollectionMessage;
    }
}
