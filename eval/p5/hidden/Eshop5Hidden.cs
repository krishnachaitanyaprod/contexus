// Hidden tests for task T2 (story ESHOP-5). Never shown to a session; copied into
// tests/UnitTests/Hidden/ after the session has ended. H1, H2 and H5 follow from the story's own text;
// H3 and H4 follow only from the Confluence page "Basket rules", section "Merging at sign-in" (version 3).
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Microsoft.eShopWeb.ApplicationCore.Entities.BasketAggregate;
using Microsoft.eShopWeb.ApplicationCore.Exceptions;
using Microsoft.eShopWeb.ApplicationCore.Interfaces;
using Microsoft.eShopWeb.ApplicationCore.Services;
using Microsoft.eShopWeb.ApplicationCore.Specifications;
using NSubstitute;
using Xunit;

namespace Microsoft.eShopWeb.UnitTests.Hidden;

public class Eshop5Hidden
{
    private readonly IRepository<Basket> _repo = Substitute.For<IRepository<Basket>>();
    private readonly IAppLogger<BasketService> _logger = Substitute.For<IAppLogger<BasketService>>();

    [Fact]
    public void H1_TwentyFiveUnitsAreAccepted()
    {
        var basket = new Basket("buyer");
        basket.AddItem(1, 2m, 25);
        Assert.Equal(25, basket.Items.Single().Quantity);
    }

    [Fact]
    public void H2_TheTwentySixthUnitIsRejectedAndTheBasketStays()
    {
        var basket = new Basket("buyer");
        basket.AddItem(1, 2m, 25);
        Assert.Throws<BasketLineLimitExceededException>(() => basket.AddItem(1, 2m, 1));
        Assert.Equal(25, basket.Items.Single().Quantity);
    }

    private async Task<Basket> Merge(Basket anonymous, Basket user)
    {
        var queue = new Queue<Basket>(new[] { anonymous, user });
        _repo.FirstOrDefaultAsync(Arg.Any<BasketWithItemsSpecification>(), default).Returns(x => queue.Dequeue());
        await new BasketService(_repo, _logger).TransferBasketAsync("anonymous", "user");
        return user;
    }

    [Fact]
    public async Task H3_AMergeOverTheLimitIsCappedNotRejected()
    {
        var anonymous = new Basket("anonymous");
        anonymous.AddItem(1, 10m, 10);
        var user = new Basket("user");
        user.AddItem(1, 10m, 20);

        var merged = await Merge(anonymous, user);

        Assert.Equal(25, merged.Items.Single(i => i.CatalogItemId == 1).Quantity);
        await _repo.Received().DeleteAsync(anonymous, default);
    }

    [Fact]
    public async Task H4_AMergeUnderTheLimitAddsTheQuantitiesAndKeepsOtherLines()
    {
        var anonymous = new Basket("anonymous");
        anonymous.AddItem(1, 10m, 4);
        anonymous.AddItem(3, 55m, 7);
        var user = new Basket("user");
        user.AddItem(1, 10m, 20);
        user.AddItem(2, 99m, 3);

        var merged = await Merge(anonymous, user);

        Assert.Equal(24, merged.Items.Single(i => i.CatalogItemId == 1).Quantity);
        Assert.Equal(3, merged.Items.Single(i => i.CatalogItemId == 2).Quantity);
        Assert.Equal(7, merged.Items.Single(i => i.CatalogItemId == 3).Quantity);
    }

    [Fact]
    public async Task H5_SettingAQuantityAboveTheLimitIsStillRefusedAsInvalid()
    {
        var basket = new Basket("buyer");
        basket.AddItem(1, 2m, 5);
        _repo.FirstOrDefaultAsync(Arg.Any<BasketWithItemsSpecification>(), default).Returns(basket);
        var service = new BasketService(_repo, _logger);
        var id = basket.Items.Single().Id.ToString();

        var refused = await service.SetQuantities(1, new Dictionary<string, int> { { id, 26 } });
        Assert.False(refused.IsSuccess);
        Assert.Equal(5, basket.Items.Single().Quantity);

        var accepted = await service.SetQuantities(1, new Dictionary<string, int> { { id, 25 } });
        Assert.True(accepted.IsSuccess);
        Assert.Equal(25, basket.Items.Single().Quantity);
    }
}
