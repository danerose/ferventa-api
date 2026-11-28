import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { MaintenanceService } from './maintenance.service';
import { Maintenance } from './schemas/maintenance.schema';
import { Appointment } from '../appointments/schemas/appointment.schema';
import { VehiclesService } from '../vehicles/vehicles.service';
import { CustomersService } from '../customers/customers.service';
import { InventoryService } from '../inventory/inventory.service';
import { SalesService } from '../sales/sales.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';

describe('MaintenanceService - findAll', () => {
  let service: MaintenanceService;
  let mockMaintenanceModel: any;

  beforeEach(async () => {
    mockMaintenanceModel = {
      find: jest.fn().mockReturnValue({
        populate: jest.fn().mockReturnValue({
          sort: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue([]),
          }),
        }),
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MaintenanceService,
        {
          provide: getModelToken(Maintenance.name),
          useValue: mockMaintenanceModel,
        },
        {
          provide: getModelToken(Appointment.name),
          useValue: {},
        },
        {
          provide: VehiclesService,
          useValue: { findAll: jest.fn().mockResolvedValue([]) },
        },
        {
          provide: CustomersService,
          useValue: { findAll: jest.fn().mockResolvedValue([]) },
        },
        {
          provide: InventoryService,
          useValue: {},
        },
        {
          provide: SalesService,
          useValue: {},
        },
        {
          provide: AuditLogsService,
          useValue: { logAction: jest.fn().mockResolvedValue(undefined) },
        },
      ],
    }).compile();

    service = module.get<MaintenanceService>(MaintenanceService);
  });

  it('should filter by delivered status and date range without imposing 7-day restriction when from/to are present', async () => {
    await service.findAll('branch-123', {
      scope: 'delivered_recent',
      from: '2026-08-31',
      to: '2026-09-05',
      dateField: 'deliveredAt',
    });

    expect(mockMaintenanceModel.find).toHaveBeenCalledTimes(1);
    const query = mockMaintenanceModel.find.mock.calls[0][0];

    expect(query.branch).toBe('branch-123');
    expect(query.status).toBe('delivered');
    // It should NOT have a sevenDaysAgo restriction in $and
    expect(query.$and).toBeUndefined();
    // It should have the date conditions in $or
    expect(query.$or).toEqual([
      {
        deliveredAt: {
          $gte: new Date('2026-08-31T00:00:00.000Z'),
          $lte: new Date('2026-09-05T23:59:59.999Z'),
        },
      },
      {
        deliveredAt: null,
        endDate: {
          $gte: new Date('2026-08-31T00:00:00.000Z'),
          $lte: new Date('2026-09-05T23:59:59.999Z'),
        },
      },
    ]);
  });

  it('should apply 7-day fallback when scope is delivered_recent and no dates are provided', async () => {
    await service.findAll('branch-123', {
      scope: 'delivered_recent',
    });

    expect(mockMaintenanceModel.find).toHaveBeenCalledTimes(1);
    const query = mockMaintenanceModel.find.mock.calls[0][0];

    expect(query.branch).toBe('branch-123');
    expect(query.status).toBe('delivered');
    expect(query.$or).toBeDefined();
    expect(query.$or[0].deliveredAt.$gte).toBeInstanceOf(Date);
  });
});

describe('MaintenanceService - itemsUsed (non-deducting supplies)', () => {
  let service: MaintenanceService;
  let mockMaintenanceModel: any;
  let mockInventoryService: any;

  const validOrderId = '507f1f77bcf86cd799439011';
  const validProductId = '507f1f77bcf86cd799439022';
  const branchId = 'branch-123';
  const userId = '507f1f77bcf86cd799439033';

  beforeEach(async () => {
    const orderDoc: any = {
      _id: validOrderId,
      branch: branchId,
      status: 'in_progress',
      itemsUsed: [],
      markModified: jest.fn(),
      save: jest.fn().mockImplementation(async () => orderDoc),
    };

    mockMaintenanceModel = {
      findOne: jest.fn().mockReturnValue({
        populate: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(orderDoc),
        }),
      }),
    };

    mockInventoryService = {
      findProductById: jest.fn().mockResolvedValue({
        _id: validProductId,
        sku: 'ACE-10W40',
        name: 'Aceite Sintético 10W40',
        costPrice: 120,
        sellingPrice: 250,
        stock: 15,
      }),
      registerMovement: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MaintenanceService,
        {
          provide: getModelToken(Maintenance.name),
          useValue: mockMaintenanceModel,
        },
        {
          provide: getModelToken(Appointment.name),
          useValue: {},
        },
        {
          provide: VehiclesService,
          useValue: {},
        },
        {
          provide: CustomersService,
          useValue: {},
        },
        {
          provide: InventoryService,
          useValue: mockInventoryService,
        },
        {
          provide: SalesService,
          useValue: {},
        },
        {
          provide: AuditLogsService,
          useValue: { logAction: jest.fn().mockResolvedValue(undefined) },
        },
      ],
    }).compile();

    service = module.get<MaintenanceService>(MaintenanceService);
  });

  it('addItemUsed adds product snapshot without deducting inventory stock', async () => {
    const result = await service.addItemUsed(
      validOrderId,
      branchId,
      { productId: validProductId, quantity: 2 },
      userId,
    );

    expect(mockInventoryService.findProductById).toHaveBeenCalledWith(
      validProductId,
      branchId,
    );
    expect(mockInventoryService.registerMovement).not.toHaveBeenCalled();
    expect(result.itemsUsed).toHaveLength(1);
    expect(result.itemsUsed[0]).toMatchObject({
      sku: 'ACE-10W40',
      name: 'Aceite Sintético 10W40',
      quantity: 2,
      costPriceSnapshot: 120,
      sellingPriceSnapshot: 250,
    });
  });

  it('addItemUsed increments quantity when the same product is added again', async () => {
    await service.addItemUsed(
      validOrderId,
      branchId,
      { productId: validProductId, quantity: 1 },
      userId,
    );
    const result = await service.addItemUsed(
      validOrderId,
      branchId,
      { productId: validProductId, quantity: 3 },
      userId,
    );

    expect(mockInventoryService.registerMovement).not.toHaveBeenCalled();
    expect(result.itemsUsed).toHaveLength(1);
    expect(result.itemsUsed[0].quantity).toBe(4);
  });

  it('updateItemUsedQuantity and removeItemUsed modify itemsUsed without touching stock', async () => {
    await service.addItemUsed(
      validOrderId,
      branchId,
      { productId: validProductId, quantity: 2 },
      userId,
    );

    const updated = await service.updateItemUsedQuantity(
      validOrderId,
      branchId,
      validProductId,
      { quantity: 5 },
      userId,
    );
    expect(updated.itemsUsed[0].quantity).toBe(5);

    const afterRemove = await service.removeItemUsed(
      validOrderId,
      branchId,
      validProductId,
      userId,
    );
    expect(afterRemove.itemsUsed).toHaveLength(0);
    expect(mockInventoryService.registerMovement).not.toHaveBeenCalled();
  });
});
